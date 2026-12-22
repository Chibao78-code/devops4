// Usage: npm run check:alerts
// Checks every alert of observability/prometheus/rules against the conventions of alert-rules.ts:
// severity, summary, description, runbook_url to an existing docs/runbooks/<alert>.md, dashboard_url
// to a dashboard in Git, and a promtool test that expects it to fire. Exit 1 on any problem.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { alertProblems, alertRules, alertTestCases } from './alert-rules.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const at = (...parts: string[]) => join(root, ...parts);
const filesIn = (dir: string, suffix: string) =>
  readdirSync(dir)
    .filter((name) => name.endsWith(suffix))
    .sort();

const rulesDir = at('observability', 'prometheus', 'rules');
const testsDir = at('observability', 'prometheus', 'tests');
const dashboardsDir = at('observability', 'grafana', 'dashboards');
const runbooksDir = at('docs', 'runbooks');

const rules = filesIn(rulesDir, '.yml').map((name) => ({
  file: `observability/prometheus/rules/${name}`,
  alerts: alertRules(readFileSync(join(rulesDir, name), 'utf8')),
}));
const tests = filesIn(testsDir, '.test.yml').map((name) => ({
  file: `observability/prometheus/tests/${name}`,
  cases: alertTestCases(readFileSync(join(testsDir, name), 'utf8')),
}));
const dashboardUids = new Set(
  filesIn(dashboardsDir, '.json').map(
    (name) => (JSON.parse(readFileSync(join(dashboardsDir, name), 'utf8')) as { uid: string }).uid,
  ),
);
// Until S4-07 adds docs/runbooks the existence of the runbooks is not checked (made mandatory there).
const runbooks = existsSync(runbooksDir) ? new Set(filesIn(runbooksDir, '.md')) : undefined;

const problems = alertProblems({ rules, tests, dashboardUids, runbooks });
const alerts = rules.reduce((sum, r) => sum + r.alerts.length, 0);
const cases = tests.reduce((sum, t) => sum + t.cases.length, 0);
for (const problem of problems) console.error(`problem: ${problem}`);
console.log(
  `${alerts} alert(s) in ${rules.length} rule file(s), ${cases} alert test case(s), ` +
    `${runbooks?.size ?? 0} runbook(s): ${problems.length} problem(s).`,
);
process.exit(problems.length === 0 ? 0 : 1);
