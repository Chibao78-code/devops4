import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  amtoolArgs,
  parseRouteCases,
  resolveRoute,
  routeTimingProblems,
} from '../src/alertmanager-routes.ts';
import { isYamlMap, parseYamlSubset } from '../src/yaml-subset.ts';

const root = new URL('../../../', import.meta.url);
const repoFile = (path: string) => readFileSync(new URL(path, root), 'utf8');

describe('parseRouteCases', () => {
  it('reads receiver and labels, skipping comments and blank lines', () => {
    const cases = parseRouteCases('# c\n\ntelegram alertname=X severity=critical\n');
    assert.deepEqual(cases, [
      { line: 3, receiver: 'telegram', labels: ['alertname=X', 'severity=critical'] },
    ]);
    assert.deepEqual(amtoolArgs('am.yml', cases[0] as never), [
      'config',
      'routes',
      'test',
      '--config.file=am.yml',
      '--verify.receivers=telegram',
      'alertname=X',
      'severity=critical',
    ]);
  });

  it('reads the expected timings before the labels, and leaves them out of amtool', () => {
    const [c] = parseRouteCases('telegram group_interval:1m repeat_interval:1h alertname=X\n');
    assert.deepEqual(c, {
      line: 1,
      receiver: 'telegram',
      labels: ['alertname=X'],
      timings: { group_interval: '1m', repeat_interval: '1h' },
    });
    assert.ok(!amtoolArgs('am.yml', c).some((arg) => arg.includes('group_interval')));
  });

  for (const [text, reason] of [
    ['telegram', /no labels/],
    ['telegram group_interval:soon alertname=X', /not a timing/],
    ['telegram severity=critical', /no alertname/],
    ['telegram alertname=X "quoted"', /not name=value/],
    ['tele;gram alertname=X', /not a receiver name/],
  ] as const) {
    it(`rejects ${text}`, () => assert.throws(() => parseRouteCases(text), reason));
  }
});

const TREE = `route:
  receiver: a
  group_interval: 5m
  routes:
    - matchers: [alertname="W"]
      receiver: b
      repeat_interval: 50s
    - matchers: [severity="critical", alertname=~"X.+"]
      receiver: c
      group_interval: 1m
    - matchers: [severity!="info"]
      routes:
        - matchers: [team="t"]
          receiver: d
`;

describe('resolveRoute', () => {
  it('takes the first matching child and inherits the values it does not set', () => {
    assert.deepEqual(resolveRoute(TREE, { alertname: 'W' }), {
      receiver: 'b',
      timings: { group_wait: '30s', group_interval: '5m', repeat_interval: '50s' },
    });
    assert.equal(
      resolveRoute(TREE, { alertname: 'Xy', severity: 'critical' }).timings.group_interval,
      '1m',
    );
    assert.equal(resolveRoute(TREE, { alertname: 'X', severity: 'critical' }).receiver, 'a');
    assert.equal(resolveRoute(TREE, { alertname: 'Y', team: 't' }).receiver, 'd');
    assert.equal(resolveRoute(TREE, { alertname: 'Y', severity: 'info' }).receiver, 'a');
  });

  it('reports a case whose route applies other timings', () => {
    const cases = parseRouteCases('c group_interval:2m alertname=Xy severity=critical\n');
    assert.deepEqual(routeTimingProblems(TREE, cases), [
      'line 1: group_interval is 1m, expected 2m',
    ]);
  });
});

describe('observability/alertmanager of this repository', () => {
  const config = parseYamlSubset(repoFile('observability/alertmanager/alertmanager.yml'));
  const receivers = new Set(
    (isYamlMap(config) && Array.isArray(config['receivers']) ? config['receivers'] : []).map((r) =>
      isYamlMap(r) ? r['name'] : undefined,
    ),
  );
  const cases = parseRouteCases(repoFile('observability/alertmanager/routes.cases'));

  it('names only receivers of alertmanager.yml in routes.cases', () => {
    for (const c of cases) assert.ok(receivers.has(c.receiver), `line ${c.line}: ${c.receiver}`);
  });

  it('covers every receiver and the two special routes of plan section 6', () => {
    assert.deepEqual(new Set(cases.map((c) => c.receiver)), receivers);
    const routeOf = (alert: string) =>
      cases.find((c) => c.labels.includes(`alertname=${alert}`))?.receiver;
    assert.equal(routeOf('Watchdog'), 'healthchecks-heartbeat');
    assert.equal(routeOf('AlertmanagerNotificationsFailing'), 'healthchecks-fail');
  });

  // D86: a failing webhook (healthchecks.io) must not report to itself.
  it('sends AlertmanagerNotificationsFailing of the webhook to Telegram, the others to /fail', () => {
    const text = repoFile('observability/alertmanager/alertmanager.yml');
    const route = (integration: string) =>
      resolveRoute(text, {
        alertname: 'AlertmanagerNotificationsFailing',
        severity: 'critical',
        env: 'local',
        integration,
      }).receiver;
    assert.equal(route('webhook'), 'telegram');
    assert.equal(route('telegram'), 'healthchecks-fail');
    assert.equal(route('email'), 'healthchecks-fail');
    const webhook = cases.find(
      (c) =>
        c.labels.includes('alertname=AlertmanagerNotificationsFailing') &&
        c.labels.includes('integration=webhook'),
    );
    assert.equal(webhook?.receiver, 'telegram', 'routes.cases must test the webhook case (amtool)');
  });

  it('applies the timings the cases expect (D52: critical group_interval 1m)', () => {
    const text = repoFile('observability/alertmanager/alertmanager.yml');
    assert.deepEqual(routeTimingProblems(text, cases), []);
    const critical = cases.find((c) => c.labels.includes('severity=critical') && c.timings);
    assert.equal(critical?.timings?.group_interval, '1m');
  });

  it('keeps every secret in a file, none in the configuration', () => {
    const text = repoFile('observability/alertmanager/alertmanager.yml');
    for (const key of ['bot_token:', 'chat_id:', ' url:', 'api_url:']) {
      assert.ok(!text.includes(key), `alertmanager.yml must not set ${key.trim()}`);
    }
  });

  // amtool config routes test does not evaluate inhibit_rules, so the rules are checked here.
  it('lets PostgresDown and RedisDown inhibit the app-layer alerts of their env (D61)', () => {
    const rules =
      isYamlMap(config) && Array.isArray(config['inhibit_rules']) ? config['inhibit_rules'] : [];
    for (const source of ['PostgresDown', 'RedisDown']) {
      const rule = rules.find(
        (r) =>
          isYamlMap(r) &&
          JSON.stringify(r['source_matchers']) === JSON.stringify([`alertname="${source}"`]),
      );
      assert.ok(isYamlMap(rule), `no inhibit rule with source ${source}`);
      assert.deepEqual(rule['target_matchers'], ['layer="app"']);
      assert.deepEqual(rule['equal'], ['env']);
      const routed = cases.find((c) => c.labels.includes(`alertname=${source}`));
      assert.equal(routed?.receiver, 'telegram', `${source} must page (routes.cases)`);
    }
  });

  // D85: the staging host down explains its container alerts and the targets that run on it
  // (TargetDown), not the targets of the monitoring host.
  it('lets NodeExporterDown inhibit the container alerts and TargetDown of staging-host jobs', () => {
    const rules =
      isYamlMap(config) && Array.isArray(config['inhibit_rules']) ? config['inhibit_rules'] : [];
    const fromNode = rules.filter(
      (r) =>
        isYamlMap(r) &&
        JSON.stringify(r['source_matchers']) === JSON.stringify(['alertname="NodeExporterDown"']),
    );
    assert.ok(fromNode.length > 0, 'no inhibit rule with source NodeExporterDown');
    const matches = (matcher: unknown, labels: Record<string, string>): boolean => {
      const m = typeof matcher === 'string' ? /^(\w+)(=~|!~|!=|=)"(.*)"$/.exec(matcher) : null;
      assert.ok(m, `matcher ${String(matcher)}`);
      const [, name = '', op, value = ''] = m;
      const actual = labels[name] ?? '';
      if (op === '=') return actual === value;
      if (op === '!=') return actual !== value;
      const re = new RegExp(`^(?:${value})$`);
      return op === '=~' ? re.test(actual) : !re.test(actual);
    };
    const inhibited = (labels: Record<string, string>) =>
      fromNode.some(
        (r) =>
          isYamlMap(r) &&
          JSON.stringify(r['equal']) === JSON.stringify(['env']) &&
          Array.isArray(r['target_matchers']) &&
          r['target_matchers'].every((t) => matches(t, labels)),
      );
    const alert = (alertname: string, job = '') => ({ alertname, job, env: 'staging' });
    for (const labels of [
      alert('ContainerRestarted', 'cadvisor'),
      alert('ContainerMemoryNearLimit', 'cadvisor'),
      alert('TargetDown', 'postgres'),
      alert('TargetDown', 'redis'),
      alert('TargetDown', 'cadvisor'),
      alert('TargetDown', 'caddy'),
    ]) {
      assert.ok(inhibited(labels), `${labels.alertname} of ${labels.job} must be inhibited`);
    }
    for (const labels of [
      alert('TargetDown', 'grafana'),
      alert('TargetDown', 'alertmanager'),
      alert('TargetDown', 'prometheus'),
      alert('TargetDown', 'blackbox-gateway'),
      alert('NodeExporterDown', 'node'),
      alert('ServiceDown', 'api'),
      alert('PostgresDown', 'postgres'),
    ]) {
      assert.ok(!inhibited(labels), `${labels.alertname} of ${labels.job} must not be inhibited`);
    }
  });
});
