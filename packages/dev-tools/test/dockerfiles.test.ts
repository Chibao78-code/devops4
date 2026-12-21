import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  copiedSources,
  imageProblems,
  parseDockerfile,
  runtimeWorkspaces,
  workspaceProblems,
  type Workspace,
} from '../src/dockerfile-policy.ts';

const root = new URL('../../../', import.meta.url);
const repoFile = (path: string) => readFileSync(new URL(path, root), 'utf8');
const exists = (path: string) => existsSync(new URL(path, root));

/** The workspaces on this branch, read from their package.json files. */
function repoWorkspaces(): Workspace[] {
  return ['apps', 'packages'].flatMap((group) =>
    readdirSync(new URL(`${group}/`, root))
      .map((name) => `${group}/${name}`)
      .filter((dir) => exists(`${dir}/package.json`))
      .map((dir) => {
        const manifest = JSON.parse(repoFile(`${dir}/package.json`)) as {
          name: string;
          dependencies?: Record<string, string>;
        };
        return { name: manifest.name, dir, dependencies: Object.keys(manifest.dependencies ?? {}) };
      }),
  );
}

/** Node services built with npm workspaces (apps/web builds with Next.js instead). */
const NODE_SERVICES = [
  { dir: 'apps/api', name: '@flashmart/api' },
  { dir: 'apps/payment-mock', name: '@flashmart/payment-mock' },
  { dir: 'apps/worker', name: '@flashmart/worker' },
];

describe('the Dockerfiles of this repository', () => {
  const dockerfiles = readdirSync(new URL('apps/', root))
    .map((name) => `apps/${name}/Dockerfile`)
    .filter(exists);

  it('include the three Node services', () => {
    for (const service of NODE_SERVICES) {
      assert.ok(dockerfiles.includes(`${service.dir}/Dockerfile`), service.dir);
    }
  });

  for (const path of dockerfiles) {
    it(`${path} runs as non-root, has a healthcheck on the internal port and the build version`, () => {
      assert.deepEqual(imageProblems(repoFile(path)), []);
    });
  }

  const workspaces = repoWorkspaces();
  for (const service of NODE_SERVICES.filter((s) => exists(`${s.dir}/package.json`))) {
    it(`${service.dir}/Dockerfile installs and copies exactly the workspaces it needs`, () => {
      assert.deepEqual(
        workspaceProblems(repoFile(`${service.dir}/Dockerfile`), service.name, workspaces),
        [],
      );
    });
  }

  it('apps/worker/Dockerfile matches the worker of the S1-07 branch (worker -> jobs -> telemetry)', () => {
    // The worker app is written on its own branch; its manifests there declare these dependencies.
    const worker: Workspace[] = [
      {
        name: '@flashmart/worker',
        dir: 'apps/worker',
        dependencies: ['@flashmart/jobs', 'bullmq'],
      },
      { name: '@flashmart/jobs', dir: 'packages/jobs', dependencies: ['@flashmart/telemetry'] },
      { name: '@flashmart/telemetry', dir: 'packages/telemetry', dependencies: ['pino'] },
      { name: '@flashmart/api', dir: 'apps/api', dependencies: ['@flashmart/telemetry'] },
    ];
    assert.deepEqual(
      workspaceProblems(repoFile('apps/worker/Dockerfile'), '@flashmart/worker', worker),
      [],
    );
  });
});

const GOOD = [
  'ARG NODE_IMAGE=node:26.15.0-alpine',
  'FROM ${NODE_IMAGE} AS deps',
  'COPY package.json package-lock.json ./',
  'COPY apps/api/package.json apps/api/',
  'COPY packages/telemetry/package.json packages/telemetry/',
  'RUN npm ci --omit=dev --workspace=@flashmart/api --ignore-scripts',
  'FROM ${NODE_IMAGE}',
  'ARG VERSION=0.0.0-dev',
  'ARG GIT_SHA=unknown',
  'ENV NODE_ENV=production \\',
  '    VERSION=${VERSION} \\',
  '    GIT_SHA=${GIT_SHA}',
  'COPY --from=deps /app ./',
  'COPY packages/telemetry/src packages/telemetry/src',
  'COPY apps/api/src apps/api/src',
  'USER node',
  'HEALTHCHECK --interval=10s \\',
  '  CMD wget -q -O /dev/null "http://127.0.0.1:${INTERNAL_PORT}/readyz" || exit 1',
  'CMD ["node", "src/main.ts"]',
].join('\n');

const WORKSPACES: Workspace[] = [
  { name: '@flashmart/api', dir: 'apps/api', dependencies: ['@flashmart/telemetry', 'express'] },
  { name: '@flashmart/telemetry', dir: 'packages/telemetry', dependencies: ['pino'] },
  { name: '@flashmart/dev-tools', dir: 'packages/dev-tools', dependencies: [] },
];

/** GOOD with one line replaced. */
const variant = (from: string, to: string) => {
  assert.ok(GOOD.includes(from), from);
  return GOOD.replace(from, to);
};

describe('parseDockerfile', () => {
  it('splits stages and joins continuation lines', () => {
    const stages = parseDockerfile(GOOD);
    assert.deepEqual(
      stages.map((s) => s.name),
      ['deps', undefined],
    );
    const env = stages[1]?.instructions.find((i) => i.keyword === 'ENV');
    assert.equal(env?.args, 'NODE_ENV=production VERSION=${VERSION} GIT_SHA=${GIT_SHA}');
    assert.deepEqual(copiedSources(stages[0] as (typeof stages)[0]), [
      'package.json',
      'package-lock.json',
      'apps/api/package.json',
      'packages/telemetry/package.json',
    ]);
  });
});

describe('imageProblems', () => {
  it('accepts an image that follows the rules', () => {
    assert.deepEqual(imageProblems(GOOD), []);
  });

  it('rejects root, a missing or wrong healthcheck, a missing version and npm start', () => {
    assert.equal(imageProblems(variant('USER node', 'USER root')).length, 1);
    assert.equal(imageProblems(variant('USER node', '')).length, 1);
    assert.match(
      imageProblems(variant('${INTERNAL_PORT}/readyz', '4000/readyz'))[0] ?? '',
      /internal port/,
    );
    assert.equal(imageProblems(variant('ARG GIT_SHA=unknown', '')).length, 1);
    assert.equal(imageProblems(variant('    GIT_SHA=${GIT_SHA}', '    GIT_SHA=fixed')).length, 1);
    assert.match(
      imageProblems(variant('CMD ["node", "src/main.ts"]', 'CMD ["npm", "start"]'))[0] ?? '',
      /exec form/,
    );
  });
});

describe('workspaceProblems', () => {
  it('accepts the lockfile, the needed manifests and code, and nothing else', () => {
    assert.deepEqual(workspaceProblems(GOOD, '@flashmart/api', WORKSPACES), []);
  });

  it('finds the workspaces a service needs, transitively', () => {
    assert.deepEqual(
      runtimeWorkspaces('@flashmart/api', WORKSPACES).map((w) => w.dir),
      ['apps/api', 'packages/telemetry'],
    );
  });

  it('rejects a missing manifest or code of a needed workspace', () => {
    assert.deepEqual(
      workspaceProblems(
        variant('COPY packages/telemetry/package.json packages/telemetry/', ''),
        '@flashmart/api',
        WORKSPACES,
      ),
      ['the dependency stage must copy packages/telemetry/package.json (@flashmart/telemetry)'],
    );
    assert.deepEqual(
      workspaceProblems(
        variant('COPY packages/telemetry/src packages/telemetry/src', ''),
        '@flashmart/api',
        WORKSPACES,
      ),
      ['the final stage must copy packages/telemetry/src (@flashmart/telemetry)'],
    );
  });

  it('rejects dev dependencies, every workspace, an unneeded workspace and no lockfile', () => {
    const ci = 'RUN npm ci --omit=dev --workspace=@flashmart/api --ignore-scripts';
    assert.equal(
      workspaceProblems(variant(ci, 'RUN npm ci'), '@flashmart/api', WORKSPACES).length,
      2,
    );
    assert.deepEqual(
      workspaceProblems(
        variant('COPY apps/api/src apps/api/src', 'COPY apps/api/src packages/dev-tools/src apps/'),
        '@flashmart/api',
        WORKSPACES,
      ),
      ['copies packages/dev-tools, which @flashmart/api does not need at runtime'],
    );
    assert.deepEqual(
      workspaceProblems(
        variant('COPY package.json package-lock.json ./', 'COPY package.json ./'),
        '@flashmart/api',
        WORKSPACES,
      ),
      ['the dependency stage must copy package-lock.json'],
    );
  });
});
