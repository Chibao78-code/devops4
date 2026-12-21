// Rules for the app Dockerfiles (plan S1-11, TL decision D21), checked without Docker so `npm test`
// catches a broken Dockerfile on a machine that cannot build images. CI builds them for real.

export interface Instruction {
  /** Upper-case keyword, e.g. COPY. */
  keyword: string;
  args: string;
  line: number;
}

export interface Stage {
  name: string | undefined;
  instructions: Instruction[];
}

/** Instructions grouped by stage. Joins `\` continuation lines and drops comments. */
export function parseDockerfile(text: string): Stage[] {
  const stages: Stage[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let content = lines[i] ?? '';
    const line = i + 1;
    if (/^\s*(#|$)/.test(content)) continue;
    while (/\\\s*$/.test(content) && i + 1 < lines.length) {
      i++;
      const next = lines[i] ?? '';
      if (/^\s*#/.test(next)) continue;
      content = `${content.replace(/\s*\\\s*$/, '')} ${next.trim()}`;
    }
    const match = /^\s*([A-Za-z]+)\s*(.*)$/.exec(content);
    if (!match?.[1]) continue;
    const instruction = { keyword: match[1].toUpperCase(), args: (match[2] ?? '').trim(), line };
    if (instruction.keyword === 'FROM') {
      stages.push({ name: /\sAS\s+(\S+)/i.exec(instruction.args)?.[1], instructions: [] });
    }
    stages.at(-1)?.instructions.push(instruction);
  }
  return stages;
}

/** Files and folders a COPY from the build context brings in (COPY --from=<stage> is skipped). */
export function copiedSources(stage: Stage): string[] {
  return stage.instructions
    .filter((i) => i.keyword === 'COPY' && !/--from=/.test(i.args))
    .flatMap((i) => {
      const parts = i.args.split(/\s+/).filter((part) => !part.startsWith('--'));
      return parts.slice(0, -1).map((source) => source.replace(/\/+$/, ''));
    });
}

/** Rules every app image follows: non-root, healthcheck, build version, node as PID 1. */
export function imageProblems(text: string): string[] {
  const stages = parseDockerfile(text);
  const final = stages.at(-1);
  if (final === undefined) return ['no FROM instruction'];
  const problems: string[] = [];
  const all = (keyword: string) => final.instructions.filter((i) => i.keyword === keyword);

  const user = all('USER').at(-1)?.args.split(':')[0];
  if (user === undefined || user === 'root' || user === '0') {
    problems.push('the final stage must switch to a non-root USER');
  }
  const healthcheck = all('HEALTHCHECK').at(-1)?.args ?? '';
  if (!/\bCMD\b/.test(healthcheck) || !/\/(healthz|readyz)\b/.test(healthcheck)) {
    problems.push('the final stage needs a HEALTHCHECK that calls /healthz or /readyz');
  } else if (!/INTERNAL_PORT|:94\d\d\b/.test(healthcheck)) {
    problems.push('the HEALTHCHECK must use the internal port (94xx), not the app port');
  }
  const args = all('ARG').map((i) => i.args.split('=')[0]);
  const env = all('ENV')
    .map((i) => i.args)
    .join(' ');
  for (const name of ['VERSION', 'GIT_SHA']) {
    if (!args.includes(name)) problems.push(`the final stage needs ARG ${name}`);
    if (!new RegExp(`\\b${name}=\\$\\{?${name}\\}?`).test(env)) {
      problems.push(`the final stage must pass ${name} to the service: ENV ${name}=\${${name}}`);
    }
  }
  const cmd = all('CMD').at(-1)?.args ?? '';
  if (!/^\[\s*"node"/.test(cmd)) {
    problems.push(
      'CMD must be the exec form ["node", ...]: no npm or shell between Docker and node',
    );
  }
  return problems;
}

export interface Workspace {
  /** Package name, e.g. @flashmart/api. */
  name: string;
  /** Folder relative to the repository root, e.g. apps/api. */
  dir: string;
  /** Names of its production dependencies. */
  dependencies: string[];
}

/** The workspace and every workspace it needs at runtime (`dependencies`, transitively). */
export function runtimeWorkspaces(name: string, workspaces: Workspace[]): Workspace[] {
  const byName = new Map(workspaces.map((w) => [w.name, w]));
  const found = new Map<string, Workspace>();
  const visit = (current: string): void => {
    const workspace = byName.get(current);
    if (workspace === undefined || found.has(current)) return;
    found.set(current, workspace);
    workspace.dependencies.forEach(visit);
  };
  visit(name);
  return [...found.values()];
}

/**
 * npm workspaces done right for a Node service image: a dependency stage with the lockfile and the
 * manifests of exactly the workspaces the service needs, `npm ci --omit=dev --workspace=<service>`,
 * and a final stage that copies the code of exactly those workspaces.
 */
export function workspaceProblems(
  text: string,
  service: string,
  workspaces: Workspace[],
): string[] {
  const stages = parseDockerfile(text);
  const final = stages.at(-1);
  const install = stages.find((stage) =>
    stage.instructions.some((i) => i.keyword === 'RUN' && /\bnpm ci\b/.test(i.args)),
  );
  if (final === undefined || install === undefined || install === final) {
    return ['needs a dependency stage that runs npm ci before the final stage'];
  }
  const problems: string[] = [];
  const ci = install.instructions.find((i) => i.keyword === 'RUN' && /\bnpm ci\b/.test(i.args));
  if (!/--omit=dev\b/.test(ci?.args ?? '')) problems.push('npm ci must use --omit=dev');
  if (
    !new RegExp(`--workspace(=|\\s+)${service.replace('/', '\\/')}(\\s|$)`).test(ci?.args ?? '')
  ) {
    problems.push(`npm ci must install only --workspace=${service}`);
  }
  const needed = runtimeWorkspaces(service, workspaces);
  const manifests = copiedSources(install);
  if (!manifests.includes('package-lock.json')) {
    problems.push('the dependency stage must copy package-lock.json');
  }
  const code = copiedSources(final);
  for (const workspace of needed) {
    if (!manifests.includes(`${workspace.dir}/package.json`)) {
      problems.push(
        `the dependency stage must copy ${workspace.dir}/package.json (${workspace.name})`,
      );
    }
    if (!code.includes(`${workspace.dir}/src`)) {
      problems.push(`the final stage must copy ${workspace.dir}/src (${workspace.name})`);
    }
  }
  const neededDirs = new Set(needed.map((w) => w.dir));
  for (const other of workspaces.filter((w) => !neededDirs.has(w.dir))) {
    if ([...manifests, ...code].some((source) => source.startsWith(`${other.dir}/`))) {
      problems.push(`copies ${other.dir}, which ${service} does not need at runtime`);
    }
  }
  return problems;
}
