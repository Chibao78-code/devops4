import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { amtoolArgs, parseRouteCases } from '../src/alertmanager-routes.ts';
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

  for (const [text, reason] of [
    ['telegram', /no labels/],
    ['telegram severity=critical', /no alertname/],
    ['telegram alertname=X "quoted"', /not name=value/],
    ['tele;gram alertname=X', /not a receiver name/],
  ] as const) {
    it(`rejects ${text}`, () => assert.throws(() => parseRouteCases(text), reason));
  }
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

  it('keeps every secret in a file, none in the configuration', () => {
    const text = repoFile('observability/alertmanager/alertmanager.yml');
    for (const key of ['bot_token:', 'chat_id:', ' url:', 'api_url:']) {
      assert.ok(!text.includes(key), `alertmanager.yml must not set ${key.trim()}`);
    }
  });
});
