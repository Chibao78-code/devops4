import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  alertProblems,
  alertRules,
  alertTestCases,
  type AlertCheckInput,
  type AlertRule,
} from '../src/alert-rules.ts';

const RULES = `groups:
  - name: g
    rules:
      - record: x:y:rate5m
        expr: sum(rate(x[5m]))
      - alert: ServiceDown
        expr: up == 0
        for: 2m
        labels:
          severity: critical
        annotations:
          summary: '{{ $labels.service }} is down'
          description: |
            Prometheus cannot scrape it.
          runbook_url: https://github.com/Chibao78-code/devops4/blob/main/docs/runbooks/ServiceDown.md
          dashboard_url: 'http://localhost:3001/d/flashmart-service-overview?var-env={{ $labels.env }}'
`;

const TESTS = `rule_files:
  - ../rules/a.yml
tests:
  - interval: 1m
    input_series: []
    alert_rule_test:
      - eval_time: 5m
        alertname: ServiceDown
        exp_alerts:
          - exp_labels:
              severity: critical
      - eval_time: 1m
        alertname: ServiceDown
        exp_alerts: []
`;

function input(alert: Partial<AlertRule>, extra: Partial<AlertCheckInput> = {}): AlertCheckInput {
  const base = alertRules(RULES)[0] as AlertRule;
  return {
    rules: [{ file: 'a.yml', alerts: [{ ...base, ...alert }] }],
    tests: [{ file: 'a.test.yml', cases: alertTestCases(TESTS) }],
    dashboardUids: new Set(['flashmart-service-overview']),
    runbooks: new Set(['ServiceDown.md']),
    ...extra,
  };
}

describe('alertRules and alertTestCases', () => {
  it('reads the alerts with labels and annotations, not the recording rules', () => {
    const [alert, ...rest] = alertRules(RULES);
    assert.equal(rest.length, 0);
    assert.equal(alert?.name, 'ServiceDown');
    assert.deepEqual(alert?.labels, { severity: 'critical' });
    assert.equal(alert?.annotations['description'], 'Prometheus cannot scrape it.\n');
  });

  it('tells a firing case from an empty one', () => {
    assert.deepEqual(alertTestCases(TESTS), [
      { alertname: 'ServiceDown', fires: true },
      { alertname: 'ServiceDown', fires: false },
    ]);
  });
});

describe('alertProblems', () => {
  it('accepts a complete, tested alert', () => {
    assert.deepEqual(alertProblems(input({})), []);
  });

  it('wants a known severity', () => {
    assert.match(alertProblems(input({ labels: {} })).join('\n'), /no severity label/);
    assert.match(
      alertProblems(input({ labels: { severity: 'page' } })).join('\n'),
      /severity "page" is not one of/,
    );
  });

  it('wants the runbook of the alert itself, and the file', () => {
    const base = alertRules(RULES)[0] as AlertRule;
    const other = {
      ...base.annotations,
      runbook_url: base.annotations['runbook_url']?.replace('ServiceDown', 'RedisDown') ?? '',
    };
    assert.match(
      alertProblems(input({ annotations: other })).join('\n'),
      /expected ".*ServiceDown\.md"/,
    );
    assert.match(
      alertProblems(input({}, { runbooks: new Set() })).join('\n'),
      /docs\/runbooks\/ServiceDown\.md, which does not exist/,
    );
  });

  it('wants a dashboard that is in Git', () => {
    assert.match(
      alertProblems(input({}, { dashboardUids: new Set(['other']) })).join('\n'),
      /uid "flashmart-service-overview", which is not in Git/,
    );
  });

  it('wants summary and description', () => {
    const base = alertRules(RULES)[0] as AlertRule;
    const annotations = { ...base.annotations, summary: ' ' };
    assert.match(alertProblems(input({ annotations })).join('\n'), /no summary annotation/);
  });

  it('wants a test that expects the alert to fire', () => {
    const problems = alertProblems(
      input({}, { tests: [{ file: 't', cases: [{ alertname: 'ServiceDown', fires: false }] }] }),
    );
    assert.match(problems.join('\n'), /no promtool test expects it to fire/);
  });

  it('refuses duplicate alert names and tests of unknown alerts', () => {
    const base = alertRules(RULES)[0] as AlertRule;
    const problems = alertProblems(
      input(
        {},
        {
          rules: [
            { file: 'a.yml', alerts: [base] },
            { file: 'b.yml', alerts: [base] },
          ],
          tests: [
            {
              file: 't',
              cases: [
                { alertname: 'ServiceDown', fires: true },
                { alertname: 'ServiceDwn', fires: true },
              ],
            },
          ],
        },
      ),
    );
    assert.match(problems.join('\n'), /also defined in a\.yml/);
    assert.match(problems.join('\n'), /tests unknown alert ServiceDwn/);
  });
});

describe('the alerts of this repository', () => {
  const root = new URL('../../../', import.meta.url);
  const dir = (path: string) => new URL(path, root);
  const names = (path: string, suffix: string) =>
    readdirSync(dir(path)).filter((name) => name.endsWith(suffix));

  it('are complete, tested, and every runbook_url opens an existing runbook (S4-04, S4-07)', () => {
    const problems = alertProblems({
      rules: names('observability/prometheus/rules/', '.yml').map((name) => ({
        file: name,
        alerts: alertRules(readFileSync(dir(`observability/prometheus/rules/${name}`), 'utf8')),
      })),
      tests: names('observability/prometheus/tests/', '.test.yml').map((name) => ({
        file: name,
        cases: alertTestCases(readFileSync(dir(`observability/prometheus/tests/${name}`), 'utf8')),
      })),
      dashboardUids: new Set(
        names('observability/grafana/dashboards/', '.json').map(
          (name) =>
            (
              JSON.parse(readFileSync(dir(`observability/grafana/dashboards/${name}`), 'utf8')) as {
                uid: string;
              }
            ).uid,
        ),
      ),
      runbooks: new Set(names('docs/runbooks/', '.md')),
    });
    assert.deepEqual(problems, []);
  });
});
