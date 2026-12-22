import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  allPanels,
  checkDashboard,
  dashboardLinkProblems,
  duplicateProblems,
  framesHaveData,
  logqlProblems,
  promqlMetricNames,
  provisionedDatasources,
  provisionedDatasourceUids,
  ruleFile,
  sourceMetricNames,
  substituteVariables,
  variableQueryExpr,
  variableReferences,
  type CheckContext,
} from '../src/dashboards.ts';

const root = new URL('../../../', import.meta.url);
const repoFile = (path: string) => readFileSync(new URL(path, root), 'utf8');

describe('promqlMetricNames', () => {
  const cases: [string, string[]][] = [
    ['up', ['up']],
    ['up{env="$env", job=~"api|web"} == 0', ['up']],
    [
      'rate(http_server_request_duration_seconds_count[5m])',
      ['http_server_request_duration_seconds_count'],
    ],
    [
      'sum by (env, service) (rate(x_total{status_code=~"5.."}[$__rate_interval])) / on (env) group_left (version) y_info',
      ['x_total', 'y_info'],
    ],
    ['sum(rate(a_total[5m])) by (le)', ['a_total']],
    ['histogram_quantile(0.95, sum by (le) (rate(h_bucket[5m])))', ['h_bucket']],
    ['service:http_requests:rate5m{service="$service"} * 60', ['service:http_requests:rate5m']],
    ['a offset 2m unless b @ start()', ['a', 'b']],
    ['count(up == 0) or vector(0)', ['up']],
    ['topk(5, count by (__name__) ({__name__=~".+"}))', []],
    ['{__name__="flashmart_build_info", env="local"}', ['flashmart_build_info']],
    ['label_replace(rate(c_total[5m]), "status_code", "$1", "code", "(.*)")', ['c_total']],
    ['clamp_max(good / (valid > 0), 1)', ['good', 'valid']],
    [
      '1 - avg without (cpu) (rate(node_cpu_seconds_total{mode="idle"}[5m]))',
      ['node_cpu_seconds_total'],
    ],
    ['max_over_time(m[1h:30s]) > 1e-3 and m2 > bool 0.5', ['m', 'm2']],
    ['a and on (env) (b > 0) # trailing comment with c', ['a', 'b']],
    ['sum without (mode) (rate(n[5m])) / ignoring (x) group_right n2', ['n', 'n2']],
    ['vector(0.995)', []],
    ['p95_5m + metric_2xx', ['p95_5m', 'metric_2xx']],
  ];
  for (const [expr, expected] of cases) {
    it(expr, () => assert.deepEqual(promqlMetricNames(expr).sort(), [...expected].sort()));
  }
});

describe('variableReferences and substituteVariables', () => {
  it('finds $var and ${var:format}, not $1', () => {
    assert.deepEqual(
      variableReferences('a{env="$env", s=~"${service:regex}"}[$__rate_interval] "$1"').sort(),
      ['__rate_interval', 'env', 'service'],
    );
  });
  it('replaces known variables and leaves the others', () => {
    const values = new Map([
      ['env', 'local'],
      ['service', 'api'],
    ]);
    assert.equal(
      substituteVariables('up{env="$env", service="${service}", x="$other"}', values),
      'up{env="local", service="api", x="$other"}',
    );
  });
});

describe('variableQueryExpr', () => {
  it('checks the selector of label_values(selector, label)', () => {
    assert.equal(variableQueryExpr('label_values(up{env="$env"}, service)'), 'up{env="$env"}');
    assert.equal(
      variableQueryExpr({
        query: 'label_values(flashmart_inventory_available_units, sku)',
        refId: 'X',
      }),
      'flashmart_inventory_available_units',
    );
  });
  it('needs no metric for label_values(label), label_names() and metrics()', () => {
    assert.equal(variableQueryExpr('label_values(env)'), undefined);
    assert.equal(variableQueryExpr('label_names()'), undefined);
    assert.equal(variableQueryExpr('metrics(flashmart_.*)'), undefined);
  });
  it('checks the expression of query_result(expr)', () => {
    assert.equal(variableQueryExpr('query_result(topk(3, x_total))'), 'topk(3, x_total)');
  });
  it('ignores what is not a query', () => {
    assert.equal(variableQueryExpr(undefined), undefined);
    assert.equal(variableQueryExpr({ qryType: 1 }), undefined);
  });
});

describe('sourceMetricNames', () => {
  it('adds the series of histograms and summaries, not the bare histogram name', () => {
    const text = `
      new Counter({ name: 'a_total', help: 'x' });
      const h = new Histogram({
        name: 'b_seconds',
        help: 'y',
      });
      new Gauge<'state'>({ name: "c_units", labelNames: ['state'] });
      new Summary({ name: 'd_seconds' });
      const notAMetric = { name: 'e' };`;
    assert.deepEqual(sourceMetricNames(text), [
      'a_total',
      'b_seconds_bucket',
      'b_seconds_sum',
      'b_seconds_count',
      'c_units',
      'd_seconds',
      'd_seconds_sum',
      'd_seconds_count',
    ]);
  });
});

describe('ruleFile', () => {
  it('reads the recorded names and the expressions, one line or a block', () => {
    const text = [
      'groups:',
      '  - name: g',
      '    rules:',
      '      - record: a:x:rate5m',
      '        expr: sum(rate(x_total[5m]))',
      '      - record: "b:y:ratio"',
      '        labels:',
      '          slo: s',
      '        expr: |',
      '          a:x:rate5m',
      '          /',
      '          (y > 0)',
      '      - alert: Z',
      "        expr: 'up == 0'",
      '        for: 2m',
    ].join('\n');
    const { records, queries } = ruleFile(text);
    assert.deepEqual(records, ['a:x:rate5m', 'b:y:ratio']);
    assert.deepEqual(
      queries.map((q) => q.expr.trim().replace(/\s+/g, ' ')),
      ['sum(rate(x_total[5m]))', 'a:x:rate5m / (y > 0)', 'up == 0'],
    );
    assert.match(queries[1]?.where ?? '', /^record b:y:ratio/);
  });
});

describe('provisionedDatasourceUids', () => {
  it('reads every uid of a datasource provisioning file', () => {
    assert.deepEqual(
      provisionedDatasourceUids(
        'datasources:\n  - name: P\n    uid: prometheus\n  - name: L\n    uid: "loki"\n',
      ),
      ['prometheus', 'loki'],
    );
  });
});

const DS = { type: 'prometheus', uid: 'prometheus' };

describe('provisionedDatasources', () => {
  it('reads the uid and the type of each datasource', () => {
    assert.deepEqual(
      provisionedDatasources(
        'apiVersion: 1\ndatasources:\n  - name: P\n    uid: prometheus\n    type: prometheus\n' +
          '  - name: L\n    type: loki\n    uid: "loki"\n    jsonData:\n      maxLines: 1000\n',
      ),
      [
        { uid: 'prometheus', type: 'prometheus' },
        { uid: 'loki', type: 'loki' },
      ],
    );
  });
});

describe('logqlProblems (S3-03)', () => {
  it('accepts selectors on env, service and container, with metadata filtered after them', () => {
    for (const expr of [
      '{env="$env", service=~"$service"} |= "$search" | request_id=~"$request_id.*"',
      'sum by (service) (rate({service=~"${service:regex}"} | detected_level="error" [$__auto]))',
      '{container!=""} | json | line_format "{{.msg}}"',
    ]) {
      assert.deepEqual(logqlProblems(expr), [], expr);
    }
  });

  it('rejects an id as a stream label, an empty selector and a query without one', () => {
    assert.deepEqual(logqlProblems('{service="api", request_id="r-1"}'), [
      'stream selector uses "request_id", not a stream label (env, service, container); filter it after the selector',
    ]);
    assert.deepEqual(logqlProblems('{}'), ['stream selector {} matches no label']);
    assert.deepEqual(logqlProblems('sum(rate(x[5m]))'), ['no stream selector {...}']);
  });
});

describe('checkDashboard with a Loki datasource', () => {
  const LOKI = { type: 'loki', uid: 'loki' };
  const lokiContext: CheckContext = {
    datasourceUids: new Set(['prometheus', 'loki']),
    knownMetrics: new Set(),
    lokiUids: new Set(['loki']),
  };
  const dashboard = (expr: string, stream = '{env="$env"}') => ({
    uid: 'flashmart-logs-test',
    title: 'Logs test',
    templating: {
      list: [
        {
          name: 'env',
          type: 'query',
          datasource: LOKI,
          query: { label: 'env', stream: '', type: 1 },
        },
        {
          name: 'service',
          type: 'query',
          datasource: LOKI,
          query: { label: 'service', stream, type: 1 },
        },
      ],
    },
    panels: [
      { id: 1, type: 'logs', title: 'lines', datasource: LOKI, targets: [{ refId: 'A', expr }] },
    ],
  });

  it('checks LogQL as LogQL: no metric names, stream labels only, defined variables', () => {
    const ok = checkDashboard(
      'l.json',
      JSON.stringify(
        dashboard('sum by (service) (rate({env="$env", service=~"$service"} [$__auto]))'),
      ),
      lokiContext,
    );
    assert.deepEqual(ok.problems, []);
    assert.deepEqual(ok.queries, [
      {
        where: 'panel 1 "lines" A',
        expr: 'sum by (service) (rate({env="$env", service=~"$service"} [$__auto]))',
        language: 'logql',
        datasourceUid: 'loki',
      },
    ]);
    const bad = checkDashboard(
      'l.json',
      JSON.stringify(dashboard('{order_id="$order"}', '{request_id!=""}')),
      lokiContext,
    ).problems.map((p) => `${p.where}: ${p.message}`);
    assert.deepEqual(bad, [
      'variable service: stream selector uses "request_id", not a stream label (env, service, container); filter it after the selector',
      'panel 1 "lines" A: stream selector uses "order_id", not a stream label (env, service, container); filter it after the selector',
      'panel 1 "lines" A: variable $order is not defined in templating',
    ]);
  });
});

describe('dashboardLinkProblems (S3-06)', () => {
  const board = (uid: string, variables: string[], links: unknown[] = []) => ({
    file: `${uid}.json`,
    text: JSON.stringify({
      uid,
      templating: { list: variables.map((name) => ({ name })) },
      panels: [{ id: 1, fieldConfig: { defaults: { links } } }],
    }),
  });

  it('accepts links to a dashboard in Git with its variables, and ignores other URLs', () => {
    const links = [
      { title: 'l', url: '/d/logs/logs?var-env=${env}&var-service=${service}&${__url_time_range}' },
      { title: 'docs', url: 'https://grafana.com/docs/' },
    ];
    assert.deepEqual(
      dashboardLinkProblems([board('logs', ['env', 'service']), board('o', [], links)]),
      [],
    );
  });

  it('reports an unknown dashboard uid and a variable the target does not have', () => {
    const links = [
      { url: '/d/nope/x?var-env=1' },
      { url: '/d/logs/logs?var-env=1&var-level=error' },
    ];
    assert.deepEqual(
      dashboardLinkProblems([board('logs', ['env']), board('o', [], links)]).map((p) => p.message),
      [
        'link to dashboard uid "nope", which is not in Git',
        'link sets var-level, not a variable of "logs"',
      ],
    );
  });
});

const context: CheckContext = {
  datasourceUids: new Set(['prometheus']),
  knownMetrics: new Set(['up', 'service:http_requests:rate5m']),
};

function goodDashboard(): Record<string, unknown> {
  return {
    uid: 'flashmart-test',
    title: 'Test',
    templating: {
      list: [
        { name: 'env', type: 'query', datasource: DS, query: { query: 'label_values(up, env)' } },
        { name: 'interval', type: 'interval', query: '1m,5m' },
      ],
    },
    annotations: {
      list: [
        {
          builtIn: 1,
          name: 'Annotations & Alerts',
          datasource: { type: 'grafana', uid: '-- Grafana --' },
        },
        { name: 'Deploys', datasource: DS, target: { expr: 'up{env="$env"} == 0' } },
      ],
    },
    panels: [
      { id: 1, type: 'row', title: 'r', panels: [] },
      {
        id: 2,
        type: 'timeseries',
        title: 'rps',
        datasource: DS,
        targets: [{ refId: 'A', datasource: DS, expr: 'service:http_requests:rate5m{env="$env"}' }],
      },
      {
        id: 3,
        type: 'row',
        title: 'collapsed',
        collapsed: true,
        panels: [
          {
            id: 4,
            type: 'stat',
            title: 'up',
            datasource: DS,
            targets: [{ refId: 'A', expr: 'sum(up)' }],
          },
        ],
      },
      { id: 5, type: 'text', title: 'notes' },
      // Grafana's annotation list reads the annotation store, not a datasource (DORA, plan 13.1).
      { id: 6, type: 'annolist', title: 'incidents' },
    ],
  };
}

const check = (dashboard: unknown) =>
  checkDashboard('d.json', JSON.stringify(dashboard), context).problems.map(
    (p) => `${p.where}: ${p.message}`,
  );

describe('checkDashboard', () => {
  it('accepts a correct dashboard and returns its queries', () => {
    const result = checkDashboard('d.json', JSON.stringify(goodDashboard()), context);
    assert.deepEqual(result.problems, []);
    assert.equal(result.uid, 'flashmart-test');
    assert.deepEqual(
      result.queries.map((q) => q.where),
      ['variable env', 'annotation Deploys', 'panel 2 "rps" A', 'panel 4 "up" A'],
    );
  });

  it('rejects text that is not one JSON object', () => {
    assert.match(check('{')[0] ?? '', /'\{'|JSON/);
    assert.match(
      checkDashboard('d.json', '{ "uid": ', context).problems[0]?.message ?? '',
      /invalid JSON/,
    );
    assert.match(
      checkDashboard('d.json', '[]', context).problems[0]?.message ?? '',
      /one JSON object/,
    );
  });

  it('rejects a datasource that is not provisioned, anywhere', () => {
    const d = goodDashboard();
    const panels = d['panels'] as Record<string, unknown>[];
    (panels[1] as { datasource: unknown }).datasource = {
      type: 'prometheus',
      uid: 'P1809F7CD0C75ACF3',
    };
    assert.deepEqual(check(d), [
      'panel 2 "rps": datasource {"type":"prometheus","uid":"P1809F7CD0C75ACF3"} is not a provisioned one (prometheus)',
    ]);
    const noDs = goodDashboard();
    delete ((noDs['panels'] as Record<string, unknown>[])[1] as { datasource?: unknown })
      .datasource;
    assert.match(check(noDs).join('\n'), /panel 2 "rps": no datasource/);
    const varDs = goodDashboard();
    (
      (varDs['templating'] as { list: Record<string, unknown>[] }).list[0] as {
        datasource: unknown;
      }
    ).datasource = '${DS_PROMETHEUS}';
    assert.match(check(varDs).join('\n'), /variable env: datasource "\$\{DS_PROMETHEUS\}"/);
  });

  it('rejects duplicate panel ids, nested panels of a collapsed row included', () => {
    const d = goodDashboard();
    const row = (d['panels'] as { panels?: { id: number }[] }[])[2];
    const nested = row?.panels?.[0];
    if (nested) nested.id = 2;
    assert.deepEqual(check(d), ['panel 2 "up": panel id 2 is also used by panel 2 "rps"']);
  });

  it('rejects unknown metrics and undefined variables, and allows Grafana globals', () => {
    const d = goodDashboard();
    const panel = (d['panels'] as { targets?: { expr: string }[] }[])[1];
    const target = panel?.targets?.[0];
    if (target) target.expr = 'rate(http_requests_totl{service="$service"}[$__rate_interval])';
    assert.deepEqual(check(d), [
      'panel 2 "rps" A: unknown metric or recording rule "http_requests_totl"',
      'panel 2 "rps" A: variable $service is not defined in templating',
    ]);
  });

  it('rejects a missing or repeated refId, a target without expr and a panel without query', () => {
    const d = goodDashboard();
    const panels = d['panels'] as Record<string, unknown>[];
    panels[1] = {
      ...panels[1],
      targets: [
        { refId: 'A', expr: 'up' },
        { refId: 'A', expr: 'up' },
        { refId: 'B', expr: ' ' },
      ],
    };
    panels.push({ id: 9, type: 'stat', title: 'empty', datasource: DS });
    assert.deepEqual(check(d), [
      'panel 2 "rps" A: refId must be set and unique in the panel',
      'panel 2 "rps" B: no expr',
      'panel 9 "empty": no query',
    ]);
  });

  it('rejects a bad uid, a missing title and an export made for sharing externally', () => {
    assert.deepEqual(check({ ...goodDashboard(), uid: 'a/b', title: ' ', __inputs: [] }), [
      'dashboard: uid must be 1 to 40 letters, digits, - or _ (provisioning keys on it)',
      'dashboard: title is missing',
      'dashboard: __inputs (an export "for sharing externally") cannot be provisioned',
    ]);
  });

  it('finds the panels inside rows', () => {
    assert.deepEqual(
      allPanels(goodDashboard()).map((p) => p.id),
      [1, 2, 3, 4, 5, 6],
    );
  });
});

describe('duplicateProblems', () => {
  it('reports a uid or title used by two files', () => {
    assert.deepEqual(
      duplicateProblems([
        { file: 'a.json', uid: 'x', title: 'A' },
        { file: 'b.json', uid: 'x', title: 'B' },
        { file: 'c.json', uid: 'y', title: 'A' },
      ]).map((p) => `${p.file}: ${p.message}`),
      ['b.json: uid "x" is also used by a.json', 'c.json: title "A" is also used by a.json'],
    );
  });
});

describe('framesHaveData', () => {
  it('needs a number in a value column', () => {
    assert.equal(
      framesHaveData([
        {
          data: {
            values: [
              [1, 2],
              [0.5, null],
            ],
          },
        },
      ]),
      true,
    );
    assert.equal(
      framesHaveData([
        {
          data: {
            values: [
              [1, 2],
              [null, null],
            ],
          },
        },
      ]),
      false,
    );
    assert.equal(framesHaveData([{ data: { values: [] } }]), false);
    assert.equal(framesHaveData([]), false);
    assert.equal(framesHaveData(undefined), false);
  });
});

// The repository's own dashboards and rules (plan S2-04, S2-05): npm test fails like
// npm run check:dashboards when one is broken.
describe('the dashboards of this repository', () => {
  const known = new Set<string>();
  const sources = ['apps', 'packages'].flatMap((group) =>
    readdirSync(new URL(`${group}/`, root)).flatMap((workspace) => {
      try {
        return readdirSync(new URL(`${group}/${workspace}/src/`, root), { recursive: true })
          .map(String)
          .filter((file) => file.endsWith('.ts'))
          .map((file) => `${group}/${workspace}/src/${file.replaceAll('\\', '/')}`);
      } catch {
        return [];
      }
    }),
  );
  for (const file of sources) for (const name of sourceMetricNames(repoFile(file))) known.add(name);
  const ruleFiles = readdirSync(new URL('observability/prometheus/rules/', root)).filter((f) =>
    f.endsWith('.yml'),
  );
  const rules = ruleFiles.map((file) =>
    ruleFile(repoFile(`observability/prometheus/rules/${file}`)),
  );
  for (const rule of rules) for (const name of rule.records) known.add(name);
  const external = JSON.parse(repoFile('observability/external-metrics.json')) as {
    sources: { metrics: string[] }[];
  };
  for (const source of external.sources) for (const name of source.metrics) known.add(name);
  const datasources = ['prometheus.yml', 'loki.yml'].flatMap((file) =>
    provisionedDatasources(repoFile(`observability/grafana/provisioning/datasources/${file}`)),
  );
  const repoContext: CheckContext = {
    datasourceUids: new Set(datasources.map((datasource) => datasource.uid)),
    knownMetrics: known,
    lokiUids: new Set(datasources.filter((d) => d.type === 'loki').map((d) => d.uid)),
  };
  const files = readdirSync(new URL('observability/grafana/dashboards/', root)).filter((f) =>
    f.endsWith('.json'),
  );

  it('are the five dashboards of plan S2-05, Logs (S3-06), Telemetry usage (S3-08), SLO (S4-09) and DORA (13.1)', () => {
    assert.deepEqual(files.sort(), [
      'business.json',
      'dependencies.json',
      'dora.json',
      'infrastructure.json',
      'logs.json',
      'meta-monitoring.json',
      'service-overview.json',
      'slo.json',
      'telemetry-usage.json',
    ]);
  });

  const results = files.map((file) => ({
    file,
    ...checkDashboard(file, repoFile(`observability/grafana/dashboards/${file}`), repoContext),
  }));
  for (const result of results) {
    it(`${result.file} passes the check`, () => assert.deepEqual(result.problems, []));
    it(`${result.file} draws deploys from flashmart_build_info and chaos from flashmart_chaos_fault_enabled`, () => {
      const annotations = result.queries.filter((q) => q.where.startsWith('annotation'));
      assert.ok(
        annotations.some((q) => promqlMetricNames(q.expr).includes('flashmart_build_info')),
      );
      assert.ok(
        annotations.some((q) =>
          promqlMetricNames(q.expr).includes('flashmart_chaos_fault_enabled'),
        ),
      );
    });
    it(`${result.file} reads rates and quantiles from recording rules, not raw counters`, () => {
      // LogQL counts log lines at query time; there are no recording rules for logs.
      const raw = result.queries.filter(
        (q) =>
          q.language !== 'logql' && /\b(rate|irate|increase|histogram_quantile)\s*\(/.test(q.expr),
      );
      assert.deepEqual(raw, []);
    });
  }

  it('have unique uids and titles', () => assert.deepEqual(duplicateProblems(results), []));

  const texts = files.map((file) => ({
    file,
    text: repoFile(`observability/grafana/dashboards/${file}`),
  }));
  it('link only to dashboards and variables that exist', () =>
    assert.deepEqual(dashboardLinkProblems(texts), []));

  it('link the RED panels of Service overview to the logs of their service and time range (S3-06)', () => {
    const overview = JSON.parse(
      repoFile('observability/grafana/dashboards/service-overview.json'),
    ) as {
      panels: { title: string; fieldConfig?: { defaults?: { links?: { url: string }[] } } }[];
    };
    for (const title of ['Requests per second by status', '5xx ratio', 'Latency p50, p95, p99']) {
      const panel = overview.panels.find((p) => p.title === title && p.fieldConfig !== undefined);
      const urls = panel?.fieldConfig?.defaults?.links?.map((link) => link.url) ?? [];
      assert.ok(
        urls.some(
          (url) =>
            url.startsWith('/d/flashmart-logs/') &&
            url.includes('var-service=${service}') &&
            url.includes('${__url_time_range}'),
        ),
        title,
      );
    }
  });

  it('rules use only metrics the services, other rules or the external catalogue define', () => {
    const unknown = rules.flatMap((rule) =>
      rule.queries.flatMap((q) =>
        promqlMetricNames(q.expr)
          .filter((n) => !known.has(n))
          .map((n) => `${q.where}: ${n}`),
      ),
    );
    assert.deepEqual(unknown, []);
  });
});
