import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  formatTargetFile,
  isAddress,
  MODES,
  parseArgs,
  parseTargetFile,
  renderTargets,
  scrapeJobs,
  type TargetFiles,
} from '../src/prometheus-targets.ts';

const root = new URL('../../../', import.meta.url);
const repoFile = (path: string) => readFileSync(new URL(path, root), 'utf8');
/** Jobs of blackbox_exporter probes (S4-08): several targets, path and exporter as group labels. */
const PROBE_JOBS = ['blackbox-gateway', 'blackbox-healthz'];

const CONFIG = `global:
  scrape_interval: 15s
  sample_limit: 1000
scrape_configs:
  - job_name: api
    file_sd_configs:
      - files: [targets/api.json]
    relabel_configs: &labels
      - target_label: env
        replacement: local
    sample_limit: 3000
    label_limit: 20

  # comment between jobs
  - job_name: 'payment-mock'
    file_sd_configs:
      - files: ['targets/a.json', targets/b.json]
    sample_limit: 1000 # trailing comment
  - job_name: worker
    metric_relabel_configs:
      - source_labels: [sample_limit]
        regex: 'x'
        action: drop
`;

describe('scrapeJobs', () => {
  it('reads each job, its target files and its own limits, not the global ones', () => {
    assert.deepEqual(scrapeJobs(CONFIG), [
      { name: 'api', files: ['targets/api.json'], sampleLimit: 3000, labelLimit: 20 },
      {
        name: 'payment-mock',
        files: ['targets/a.json', 'targets/b.json'],
        sampleLimit: 1000,
        labelLimit: undefined,
      },
      { name: 'worker', files: [], sampleLimit: undefined, labelLimit: undefined },
    ]);
  });

  it('stops at the next top-level key', () => {
    const jobs = scrapeJobs(`${CONFIG}remote_write:\n  - url: http://x\n    sample_limit: 5\n`);
    assert.equal(jobs.at(-1)?.sampleLimit, undefined);
  });

  it('finds nothing without scrape_configs', () => {
    assert.deepEqual(scrapeJobs('global:\n  scrape_interval: 15s\n'), []);
  });
});

describe('isAddress', () => {
  for (const ok of ['127.0.0.1:9902', 'api:9402', 'host.docker.internal:9180', '[::1]:9090']) {
    it(`accepts ${ok}`, () => assert.equal(isAddress(ok), true));
  }
  for (const bad of ['api', 'api:', ':9402', 'api:0', 'api:65536', 'http://api:9402', 'a b:1']) {
    it(`rejects ${bad}`, () => assert.equal(isAddress(bad), false));
  }
});

describe('parseTargetFile', () => {
  it('reads target groups with optional labels', () => {
    assert.deepEqual(parseTargetFile('[{"targets":["api:9402"],"labels":{"team":"x"}}]'), [
      { targets: ['api:9402'], labels: { team: 'x' } },
    ]);
    assert.deepEqual(parseTargetFile('[]'), []);
  });

  for (const [text, reason] of [
    ['{"targets":["api:9402"]}', /JSON array/],
    ['[{"targets":"api:9402"}]', /host:port/],
    ['[{"targets":["http://api:9402"]}]', /host:port/],
    ['[{"targets":["api:9402"],"labels":{"a":1}}]', /labels/],
    ['[{"targets":["api:9402"],"label":{}}]', /unknown field/],
    ['not json', /JSON/],
  ] as const) {
    it(`rejects ${text}`, () => assert.throws(() => parseTargetFile(text), reason));
  }
});

describe('renderTargets', () => {
  const source: TargetFiles = new Map([
    ['api', [{ targets: ['host.docker.internal:9402'] }]],
    ['node', [{ targets: ['node-exporter:9100'] }]],
    ['redis', [{ targets: ['redis-exporter:9121'], labels: { tier: 'data' } }]],
  ]);

  it('replaces the addresses of --set jobs, empties --skip jobs and keeps the rest', () => {
    const { files, problems } = renderTargets(source, {
      set: new Map([
        ['api', ['127.0.0.1:9902', '127.0.0.1:19199']],
        ['redis', ['127.0.0.1:19121']],
      ]),
      skip: new Set(['node']),
    });
    assert.deepEqual(problems, []);
    assert.deepEqual(
      files,
      new Map([
        ['api', [{ targets: ['127.0.0.1:9902', '127.0.0.1:19199'] }]],
        ['node', []],
        ['redis', [{ targets: ['127.0.0.1:19121'], labels: { tier: 'data' } }]],
      ]),
    );
  });

  it('refuses unknown jobs, bad addresses and a job both set and skipped', () => {
    const { problems } = renderTargets(source, {
      set: new Map([
        ['web', ['127.0.0.1:9901']],
        ['api', ['localhost']],
        ['node', ['127.0.0.1:9100']],
      ]),
      skip: new Set(['node', 'cadvisor']),
    });
    assert.equal(problems.length, 4);
    assert.match(problems.join('\n'), /unknown job "web"/);
    assert.match(problems.join('\n'), /unknown job "cadvisor"/);
    assert.match(problems.join('\n'), /"localhost" is not host:port/);
    assert.match(problems.join('\n'), /"node" is both set and skipped/);
  });

  it('gives every group of a probe job the --set addresses and the --label labels', () => {
    const probes: TargetFiles = new Map([
      [
        'blackbox-gateway',
        [
          {
            targets: ['caddy:8080'],
            labels: { __probe_path: '/', __blackbox_exporter: 'bb:9115' },
          },
          {
            targets: ['caddy:8080'],
            labels: { __probe_path: '/api/public/products', __blackbox_exporter: 'bb:9115' },
          },
        ],
      ],
    ]);
    const { files, problems } = renderTargets(probes, {
      set: new Map([['blackbox-gateway', ['127.0.0.1:8380']]]),
      skip: new Set(),
      labels: new Map<string, Record<string, string>>([
        ['blackbox-gateway', { __blackbox_exporter: '127.0.0.1:29115' }],
        ['nope', { a: 'b' }],
      ]),
    });
    assert.deepEqual(problems, ['--label: unknown job "nope"']);
    assert.deepEqual(files.get('blackbox-gateway'), [
      {
        targets: ['127.0.0.1:8380'],
        labels: { __probe_path: '/', __blackbox_exporter: '127.0.0.1:29115' },
      },
      {
        targets: ['127.0.0.1:8380'],
        labels: { __probe_path: '/api/public/products', __blackbox_exporter: '127.0.0.1:29115' },
      },
    ]);
  });

  it('gives one address to each group when there are as many addresses as groups', () => {
    const healthz: TargetFiles = new Map([
      [
        'blackbox-healthz',
        [
          { targets: ['web:9401'], labels: { __probe_service: 'web' } },
          { targets: ['api:9402'], labels: { __probe_service: 'api' } },
        ],
      ],
    ]);
    const { files } = renderTargets(healthz, {
      set: new Map([['blackbox-healthz', ['127.0.0.1:9701', '127.0.0.1:9702']]]),
      skip: new Set(),
    });
    assert.deepEqual(files.get('blackbox-healthz'), [
      { targets: ['127.0.0.1:9701'], labels: { __probe_service: 'web' } },
      { targets: ['127.0.0.1:9702'], labels: { __probe_service: 'api' } },
    ]);
  });

  it('writes JSON that parses back to the same groups', () => {
    const groups = [{ targets: ['127.0.0.1:9902'] }];
    assert.deepEqual(parseTargetFile(formatTargetFile(groups)), groups);
    assert.ok(formatTargetFile(groups).endsWith('}\n]\n'));
  });
});

describe('parseArgs', () => {
  it('reads the mode, repeated --set and --skip, and --out', () => {
    const { options, problems } = parseArgs([
      '--mode',
      'dev',
      '--set',
      'api=127.0.0.1:9902',
      '--set',
      'api=127.0.0.1:19199,127.0.0.1:19198',
      '--skip',
      'web',
      '--label',
      'blackbox-healthz:__blackbox_exporter=127.0.0.1:29115',
      '--out',
      'tmp/targets',
    ]);
    assert.deepEqual(problems, []);
    assert.deepEqual(options?.labels?.get('blackbox-healthz'), {
      __blackbox_exporter: '127.0.0.1:29115',
    });
    assert.equal(options?.mode, 'dev');
    assert.equal(options?.out, 'tmp/targets');
    assert.deepEqual(options?.set.get('api'), [
      '127.0.0.1:9902',
      '127.0.0.1:19199',
      '127.0.0.1:19198',
    ]);
    assert.deepEqual([...(options?.skip ?? [])], ['web']);
  });

  it('defaults --out to the ignored targets folder', () => {
    assert.equal(parseArgs(['--mode', 'full']).options?.out, 'observability/prometheus/targets');
  });

  for (const [argv, reason] of [
    [[], /--mode is required/],
    [['--mode', 'staging'], /--mode must be dev or full/],
    [['--mode', 'dev', '--set', 'api'], /expected <job>=<host:port>/],
    [['--mode', 'dev', '--set'], /--set needs a value/],
    [['--mode', 'dev', '--skip', '--out'], /--skip needs a value/],
    [['--mode', 'dev', '--port', '1'], /unknown argument "--port"/],
  ] as const) {
    it(`rejects ${argv.join(' ') || '(nothing)'}`, () => {
      const { options, problems } = parseArgs([...argv]);
      assert.equal(options, undefined);
      assert.match(problems.join('\n'), reason);
    });
  }
});

// The repository's own files (S2-01, S2-08): one prometheus.yml for both local modes.
describe('observability/prometheus of this repository', () => {
  const jobs = scrapeJobs(repoFile('observability/prometheus/prometheus.yml'));
  const modeFiles = (mode: string): TargetFiles =>
    new Map(
      readdirSync(new URL(`observability/prometheus/file_sd/${mode}/`, root))
        .filter((name) => name.endsWith('.json'))
        .map((name) => [
          name.slice(0, -'.json'.length),
          parseTargetFile(repoFile(`observability/prometheus/file_sd/${mode}/${name}`)),
        ]),
    );

  it('has the scrape jobs of architecture.md section 9.6 that exist in Sprint 4, once each', () => {
    assert.deepEqual(
      jobs.map((job) => job.name),
      [
        'prometheus',
        'grafana',
        'node',
        'cadvisor',
        'postgres',
        'redis',
        'caddy',
        'web',
        'api',
        'worker',
        'payment-mock',
        'alertmanager',
        'loki',
        'alloy',
        'blackbox-gateway',
        'blackbox-healthz',
      ],
    );
  });

  for (const job of jobs) {
    it(`job ${job.name} sets its own sample_limit and label_limit (S2-08)`, () => {
      assert.ok((job.sampleLimit ?? 0) > 0, 'sample_limit');
      assert.ok((job.labelLimit ?? 0) > 0, 'label_limit');
    });
    it(`job ${job.name} reads its addresses from targets/${job.name}.json only`, () => {
      assert.deepEqual(job.files, [`targets/${job.name}.json`]);
    });
  }

  for (const mode of MODES) {
    it(`file_sd/${mode} has one file per job, each with one group of one target`, () => {
      const files = modeFiles(mode);
      assert.deepEqual([...files.keys()].sort(), jobs.map((job) => job.name).sort());
      for (const [job, groups] of files) {
        if (PROBE_JOBS.includes(job)) {
          // Probe jobs: the probed host:port, with the path and the exporter address per group.
          for (const group of groups) {
            assert.deepEqual(
              Object.keys(group.labels ?? {}).sort(),
              job === 'blackbox-healthz'
                ? ['__blackbox_exporter', '__probe_path', '__probe_service']
                : ['__blackbox_exporter', '__probe_path'],
            );
            assert.equal(group.labels?.['__blackbox_exporter'], 'blackbox:9115', job);
          }
          continue;
        }
        assert.equal(groups.length, 1, job);
        assert.equal(groups[0]?.targets.length, 1, job);
        assert.equal(groups[0]?.labels, undefined, `${job}: labels belong in prometheus.yml`);
      }
    });
  }

  it('dev and full differ only for the services that run on the host in dev mode', () => {
    const dev = modeFiles('dev');
    const full = modeFiles('full');
    const onHost = ['caddy', 'web', 'api', 'worker', 'payment-mock'];
    for (const [job, groups] of dev) {
      if (PROBE_JOBS.includes(job)) continue;
      const devTarget = groups[0]?.targets[0] ?? '';
      const fullTarget = full.get(job)?.[0]?.targets[0] ?? '';
      if (onHost.includes(job)) {
        const port = devTarget.split(':')[1];
        assert.equal(devTarget, `host.docker.internal:${port}`, job);
        assert.equal(fullTarget, `${job}:${port}`, job);
      } else {
        assert.equal(devTarget, fullTarget, job);
      }
    }
  });

  it('dev mode uses the ports of architecture.md section 3.4', () => {
    const dev = modeFiles('dev');
    const ports = Object.fromEntries(
      [...dev]
        .filter(([job]) => !PROBE_JOBS.includes(job))
        .map(([job, groups]) => [job, groups[0]?.targets[0]?.split(':')[1]]),
    );
    assert.deepEqual(ports, {
      prometheus: '9090',
      grafana: '3000',
      node: '9100',
      cadvisor: '8080',
      postgres: '9187',
      redis: '9121',
      caddy: '9180',
      web: '9401',
      api: '9402',
      worker: '9403',
      'payment-mock': '9404',
      alertmanager: '9093',
      loki: '3100',
      alloy: '12345',
    });
  });

  it('probes the main URLs through the gateway and /healthz of every service (S4-08)', () => {
    const paths = (mode: (typeof MODES)[number], job: string) =>
      (modeFiles(mode).get(job) ?? []).flatMap((group) =>
        group.targets.map((target) => `${target}${group.labels?.['__probe_path'] ?? ''}`),
      );
    assert.deepEqual(paths('full', 'blackbox-gateway'), [
      'caddy:8080/',
      'caddy:8080/api/public/products',
    ]);
    assert.deepEqual(paths('dev', 'blackbox-gateway'), [
      'host.docker.internal:8080/',
      'host.docker.internal:8080/api/public/products',
    ]);
    assert.deepEqual(paths('full', 'blackbox-healthz'), [
      'web:9401/healthz',
      'api:9402/healthz',
      'worker:9403/healthz',
      'payment-mock:9404/healthz',
    ]);
    assert.deepEqual(
      (modeFiles('full').get('blackbox-healthz') ?? []).map((g) => g.labels?.['__probe_service']),
      ['web', 'api', 'worker', 'payment-mock'],
    );
    assert.deepEqual(
      paths('dev', 'blackbox-healthz'),
      paths('full', 'blackbox-healthz').map((p) => p.replace(/^[a-z-]+:/, 'host.docker.internal:')),
    );
  });
});
