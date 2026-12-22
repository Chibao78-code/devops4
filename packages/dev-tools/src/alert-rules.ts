// Checks of the alerting rules that promtool does not make (plan S4-03, S4-04, S4-07): every alert of
// observability/prometheus/rules has a known severity, a summary and a description, a runbook_url
// that points to its own docs/runbooks/<alert>.md in this repository, a dashboard_url that opens a
// dashboard provisioned from Git, and at least one promtool test in observability/prometheus/tests
// that expects it to fire. promtool checks the syntax and runs the tests; this checks that nothing
// is left out. Used by check-alerts.ts (npm run check:alerts) and its unit test.
import { isYamlMap, parseYamlSubset, type YamlValue } from './yaml-subset.ts';

/** Severities the routing of observability/alertmanager/alertmanager.yml knows. */
export const SEVERITIES = ['critical', 'warning', 'info', 'none'] as const;
/** Where every runbook_url points: the runbook of the alert on the main branch. */
export const RUNBOOK_BASE = 'https://github.com/Chibao78-code/devops4/blob/main/docs/runbooks/';
/** Grafana as the owner opens it: locally, or staging through the port forward (architecture 2.2). */
export const GRAFANA_BASE = 'http://localhost:3001/d/';

export interface AlertRule {
  name: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
}

export interface AlertTestCase {
  alertname: string;
  /** True when the case expects at least one alert. */
  fires: boolean;
}

function stringMap(value: YamlValue | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isYamlMap(value)) return out;
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') out[key] = item;
  }
  return out;
}

function list(value: YamlValue | undefined): YamlValue[] {
  return Array.isArray(value) ? value : [];
}

/** The alerting rules of one rule file (recording rules are skipped). */
export function alertRules(text: string): AlertRule[] {
  const doc = parseYamlSubset(text);
  const rules: AlertRule[] = [];
  for (const group of list(isYamlMap(doc) ? doc['groups'] : undefined)) {
    if (!isYamlMap(group)) continue;
    for (const rule of list(group['rules'])) {
      if (!isYamlMap(rule) || typeof rule['alert'] !== 'string') continue;
      rules.push({
        name: rule['alert'],
        labels: stringMap(rule['labels']),
        annotations: stringMap(rule['annotations']),
      });
    }
  }
  return rules;
}

/** The alert_rule_test cases of one promtool test file. */
export function alertTestCases(text: string): AlertTestCase[] {
  const doc = parseYamlSubset(text);
  const cases: AlertTestCase[] = [];
  for (const test of list(isYamlMap(doc) ? doc['tests'] : undefined)) {
    if (!isYamlMap(test)) continue;
    for (const item of list(test['alert_rule_test'])) {
      if (!isYamlMap(item) || typeof item['alertname'] !== 'string') continue;
      cases.push({ alertname: item['alertname'], fires: list(item['exp_alerts']).length > 0 });
    }
  }
  return cases;
}

export interface AlertCheckInput {
  rules: { file: string; alerts: AlertRule[] }[];
  tests: { file: string; cases: AlertTestCase[] }[];
  /** Uids of the dashboards in observability/grafana/dashboards. */
  dashboardUids: ReadonlySet<string>;
  /** File names in docs/runbooks (`ServiceDown.md`); undefined skips the existence check. */
  runbooks?: ReadonlySet<string>;
}

export function alertProblems(input: AlertCheckInput): string[] {
  const problems: string[] = [];
  const seen = new Map<string, string>();
  const firing = new Set(
    input.tests.flatMap((t) => t.cases.filter((c) => c.fires).map((c) => c.alertname)),
  );
  const defined = new Set(input.rules.flatMap((r) => r.alerts.map((a) => a.name)));

  for (const { file, alerts } of input.rules) {
    for (const alert of alerts) {
      const where = `${file}: ${alert.name}`;
      const first = seen.get(alert.name);
      if (first !== undefined) problems.push(`${where}: also defined in ${first}`);
      seen.set(alert.name, file);

      const severity = alert.labels['severity'];
      if (severity === undefined) problems.push(`${where}: no severity label`);
      else if (!(SEVERITIES as readonly string[]).includes(severity)) {
        problems.push(`${where}: severity "${severity}" is not one of ${SEVERITIES.join(', ')}`);
      }
      for (const key of ['summary', 'description']) {
        if ((alert.annotations[key] ?? '').trim() === '') {
          problems.push(`${where}: no ${key} annotation`);
        }
      }

      const runbook = alert.annotations['runbook_url'];
      const expected = `${RUNBOOK_BASE}${alert.name}.md`;
      if (runbook === undefined) problems.push(`${where}: no runbook_url annotation`);
      else if (runbook !== expected) {
        problems.push(`${where}: runbook_url is "${runbook}", expected "${expected}"`);
      } else if (input.runbooks !== undefined && !input.runbooks.has(`${alert.name}.md`)) {
        problems.push(
          `${where}: runbook_url points to docs/runbooks/${alert.name}.md, which does not exist`,
        );
      }

      const dashboard = alert.annotations['dashboard_url'];
      if (dashboard === undefined) problems.push(`${where}: no dashboard_url annotation`);
      else if (!dashboard.startsWith(GRAFANA_BASE)) {
        problems.push(`${where}: dashboard_url does not start with ${GRAFANA_BASE}`);
      } else {
        const uid = /^[^?/]+/.exec(dashboard.slice(GRAFANA_BASE.length))?.[0] ?? '';
        if (!input.dashboardUids.has(uid)) {
          problems.push(`${where}: dashboard_url opens uid "${uid}", which is not in Git`);
        }
      }

      if (!firing.has(alert.name)) {
        problems.push(`${where}: no promtool test expects it to fire`);
      }
    }
  }

  for (const { file, cases } of input.tests) {
    for (const c of cases) {
      if (!defined.has(c.alertname)) problems.push(`${file}: tests unknown alert ${c.alertname}`);
    }
  }
  return problems;
}
