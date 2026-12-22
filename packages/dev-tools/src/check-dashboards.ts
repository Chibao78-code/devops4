// Usage: npm run check:dashboards [-- --grafana-url <url> [--var <name>=<value>]... [--from <time>]]
// Static check (CI, observability.yml): every dashboard in observability/grafana/dashboards is valid
// JSON, uses the provisioned datasource uid, has unique panel ids and refIds, defines the variables
// it uses, and every metric of every query (and of every recording rule) exists: in apps/*/src or
// packages/*/src, as a recording rule, or in observability/external-metrics.json.
// Live check (--grafana-url, verification runs): each dashboard is provisioned in that Grafana and
// each query, run through Grafana's datasource API, returns data. Credentials come from
// GRAFANA_USER (default admin) and GRAFANA_PASSWORD; they are never printed.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkDashboard,
  dashboardLinkProblems,
  duplicateProblems,
  framesHaveData,
  promqlMetricNames,
  provisionedDatasources,
  provisionedDatasourceUids,
  ruleFile,
  sourceMetricNames,
  substituteVariables,
  type FoundQuery,
  type Problem,
} from './dashboards.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const at = (...parts: string[]) => join(root, ...parts);
const repoPath = (path: string) => relative(root, path).replaceAll('\\', '/');

function filesUnder(dir: string, suffix: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

function args(argv: string[]): { grafanaUrl?: string; vars: Map<string, string>; from: string } {
  const vars = new Map<string, string>();
  let grafanaUrl: string | undefined;
  let from = 'now-30m';
  for (let i = 0; i < argv.length; i++) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    if (flag === '--grafana-url') grafanaUrl = value.replace(/\/+$/, '');
    else if (flag === '--from') from = value;
    else if (flag === '--var' && value.includes('=')) {
      vars.set(value.slice(0, value.indexOf('=')), value.slice(value.indexOf('=') + 1));
    } else throw new Error(`unknown argument ${flag} ${value}`);
    i++;
  }
  return { grafanaUrl, vars, from };
}

const options = args(process.argv.slice(2));

/** The .ts files under <workspace>/src, or none when the workspace has no src folder. */
function sourceFiles(group: string, workspace: string): string[] {
  try {
    return filesUnder(at(group, workspace, 'src'), '.ts');
  } catch {
    return [];
  }
}

// Known metric names: the services' code, the recording rules, the external catalogue.
const known = new Set<string>();
for (const group of ['apps', 'packages']) {
  for (const workspace of readdirSync(at(group))) {
    for (const file of sourceFiles(group, workspace))
      for (const name of sourceMetricNames(readFileSync(file, 'utf8'))) known.add(name);
  }
}
const ruleFiles = filesUnder(at('observability', 'prometheus', 'rules'), '.yml');
const rules = ruleFiles.map((file) => ({ file, ...ruleFile(readFileSync(file, 'utf8')) }));
for (const rule of rules) for (const name of rule.records) known.add(name);
const external = JSON.parse(readFileSync(at('observability', 'external-metrics.json'), 'utf8')) as {
  sources: { name: string; metrics: string[] }[];
};
for (const source of external.sources) for (const name of source.metrics) known.add(name);

const datasourceUids = new Set(
  filesUnder(at('observability', 'grafana', 'provisioning', 'datasources'), '.yml').flatMap(
    (file) => provisionedDatasourceUids(readFileSync(file, 'utf8')),
  ),
);

const lokiUids = new Set(
  filesUnder(at('observability', 'grafana', 'provisioning', 'datasources'), '.yml').flatMap(
    (file) =>
      provisionedDatasources(readFileSync(file, 'utf8'))
        .filter((datasource) => datasource.type === 'loki')
        .map((datasource) => datasource.uid),
  ),
);

const problems: Problem[] = [];

// The recording rules may use only known metrics too (a typo there leaves a dashboard empty).
for (const rule of rules) {
  for (const query of rule.queries) {
    for (const name of promqlMetricNames(query.expr)) {
      if (!known.has(name)) {
        problems.push({
          file: repoPath(rule.file),
          where: query.where,
          message: `unknown metric "${name}"`,
        });
      }
    }
  }
}

const dashboards = filesUnder(at('observability', 'grafana', 'dashboards'), '.json').map((file) => {
  const result = checkDashboard(repoPath(file), readFileSync(file, 'utf8'), {
    datasourceUids,
    knownMetrics: known,
    lokiUids,
  });
  problems.push(...result.problems);
  return { file: repoPath(file), text: readFileSync(file, 'utf8'), ...result };
});
problems.push(...duplicateProblems(dashboards));
problems.push(...dashboardLinkProblems(dashboards));

for (const dashboard of dashboards) {
  const count = dashboard.problems.length;
  console.log(
    `${count === 0 ? 'ok  ' : 'FAIL'} ${dashboard.file} (${dashboard.uid ?? '?'}): ${dashboard.queries.length} queries`,
  );
}
for (const problem of problems) {
  console.error(`::error file=${problem.file}::${problem.where}: ${problem.message}`);
}
const queryCount = dashboards.reduce((sum, d) => sum + d.queries.length, 0);
const ruleQueries = rules.reduce((sum, r) => sum + r.queries.length, 0);
console.log(
  `${dashboards.length} dashboard(s), ${queryCount} queries, ${ruleQueries} rule expressions, ` +
    `${known.size} known metric names, datasource uid(s) ${[...datasourceUids].join(', ')}: ` +
    `${problems.length} problem(s).`,
);
if (problems.length > 0) process.exit(1);

if (options.grafanaUrl !== undefined) {
  process.exitCode = await live(options.grafanaUrl);
}

/** Runs every query of every dashboard through Grafana. Exit code 1 if one is missing or fails. */
async function live(url: string): Promise<number> {
  const password = process.env['GRAFANA_PASSWORD'];
  if (password === undefined || password === '') {
    console.error('error: set GRAFANA_PASSWORD (and GRAFANA_USER if not admin) for --grafana-url');
    return 2;
  }
  const user = process.env['GRAFANA_USER'] ?? 'admin';
  const headers = {
    Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
    'Content-Type': 'application/json',
  };
  let failures = 0;
  let withData = 0;
  let total = 0;
  const datasource = [...datasourceUids].find((uid) => !lokiUids.has(uid)) ?? 'prometheus';
  for (const dashboard of dashboards) {
    const res = await fetch(`${url}/api/dashboards/uid/${dashboard.uid ?? ''}`, { headers });
    const body = (await res.json()) as { meta?: { provisioned?: boolean; folderTitle?: string } };
    const provisioned = res.ok && body.meta?.provisioned === true;
    console.log(
      `\n${provisioned ? 'ok  ' : 'FAIL'} ${dashboard.title ?? dashboard.file}: HTTP ${res.status}, ` +
        `provisioned=${String(body.meta?.provisioned)}, folder=${body.meta?.folderTitle ?? '-'}`,
    );
    if (!provisioned) failures++;
    const values = defaultValues(dashboard.text);
    for (const [name, value] of options.vars) values.set(name, value);
    for (const query of dashboard.queries) {
      total++;
      const expr = substituteVariables(query.expr, values);
      const result = await runQuery(url, headers, datasource, expr, query);
      if (result === 'data') withData++;
      if (result === 'error') failures++;
    }
  }
  console.log(
    `\n${total} queries: ${withData} with data, ${total - withData} without; ${failures} failure(s).`,
  );
  return failures > 0 ? 1 : 0;
}

function defaultValues(text: string): Map<string, string> {
  const dashboard = JSON.parse(text) as {
    templating?: {
      list?: { name?: string; allValue?: string; current?: { value?: unknown } }[];
    };
  };
  const values = new Map<string, string>();
  for (const variable of dashboard.templating?.list ?? []) {
    const raw = variable.current?.value;
    // A multi-value variable on "All" holds ['$__all']: Grafana sends its allValue (Logs dashboard).
    const value =
      Array.isArray(raw) && raw.length === 1 && raw[0] === '$__all' ? variable.allValue : raw;
    if (variable.name !== undefined && typeof value === 'string') values.set(variable.name, value);
  }
  return values;
}

async function runQuery(
  url: string,
  headers: Record<string, string>,
  uid: string,
  expr: string,
  query: FoundQuery,
): Promise<'data' | 'empty' | 'error'> {
  const res = await fetch(`${url}/api/ds/query`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      from: options.from,
      to: 'now',
      queries: [
        {
          refId: 'A',
          datasource:
            query.language === 'logql'
              ? { type: 'loki', uid: query.datasourceUid }
              : { type: 'prometheus', uid },
          expr,
          ...(query.language === 'logql' ? { queryType: 'range' } : {}),
          range: true,
          instant: false,
          intervalMs: 15000,
          maxDataPoints: 500,
        },
      ],
    }),
  });
  const body = (await res.json()) as { results?: { A?: { frames?: unknown; error?: string } } };
  const result = body.results?.A;
  if (!res.ok || result?.error !== undefined) {
    console.log(`  ERROR   ${query.where}: HTTP ${res.status} ${result?.error ?? ''}`);
    return 'error';
  }
  const data = framesHaveData(result?.frames);
  console.log(`  ${data ? 'data   ' : 'no data'} ${query.where}`);
  return data ? 'data' : 'empty';
}
