import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { prometheusDrift, type DriftOptions } from '../src/prometheus-drift.ts';
import { isYamlMap, parseYamlSubset } from '../src/yaml-subset.ts';

const LOCAL = `global:
  scrape_interval: 15s
  sample_limit: 1000
storage:
  tsdb:
    retention:
      time: 7d
rule_files:
  - rules/*.yml
alerting:
  alertmanagers:
    - file_sd_configs:
        - files: [targets/alertmanager.json]
scrape_configs:
  - job_name: api
    file_sd_configs:
      - files: [targets/api.json]
    relabel_configs: &labels
      - target_label: env
        replacement: local
      - source_labels: [job]
        target_label: service
    sample_limit: 3000
    label_limit: 20
`;

const AWS = `global:
  scrape_interval: 15s
  sample_limit: 1000
storage:
  tsdb:
    retention:
      time: 30d
rule_files:
  - rules/*.yml
alerting:
  alertmanagers:
    - static_configs:
        - targets: [alertmanager:9093]
scrape_configs:
  - job_name: api
    ec2_sd_configs:
      - region: ap-southeast-1
        port: 9402
    relabel_configs:
      - target_label: env
        replacement: staging
      - source_labels: [job]
        target_label: service
    sample_limit: 3000
    label_limit: 20
`;

const NONE: DriftOptions = { onlyLocal: {}, onlyAws: {}, serviceRelabelDiffers: {} };
const local = (text: string) => ({ file: 'local.yml', text, env: 'local', retention: '7d' });
const aws = (text: string) => ({ file: 'aws.yml', text, env: 'staging', retention: '30d' });

describe('prometheusDrift', () => {
  it('accepts files that differ only in discovery, env and retention', () => {
    assert.deepEqual(prometheusDrift(local(LOCAL), aws(AWS), NONE), []);
  });

  it('reports a different limit, global setting, rule file or alerting setting', () => {
    const changed = AWS.replace('sample_limit: 3000', 'sample_limit: 4000')
      .replace('scrape_interval: 15s', 'scrape_interval: 30s')
      .replace('rules/*.yml', 'rules/slo.yml')
      .replace('    - static_configs:', '    - timeout: 5s\n      static_configs:');
    assert.deepEqual(prometheusDrift(local(LOCAL), aws(changed), NONE), [
      'global differs between local.yml and aws.yml',
      'rule_files differs between local.yml and aws.yml',
      'alerting (without discovery) differs between local.yml and aws.yml',
      'job api: sample_limit differs between local.yml and aws.yml',
    ]);
  });

  it('reports a wrong env, a missing service, a wrong retention and a changed service rule', () => {
    const changed = AWS.replace('replacement: staging', 'replacement: local')
      .replace('time: 30d', 'time: 15d')
      .replace('source_labels: [job]', 'source_labels: [__address__]');
    assert.deepEqual(prometheusDrift(local(LOCAL), aws(changed), NONE), [
      'aws.yml: retention 15d, expected 30d',
      'aws.yml: job api must set env to staging with one relabel rule',
      'job api: service relabeling differs between local.yml and aws.yml',
    ]);
    const noService = LOCAL.replace(
      '      - source_labels: [job]\n        target_label: service\n',
      '',
    );
    assert.ok(
      prometheusDrift(local(noService), aws(AWS), NONE).includes(
        'local.yml: job api sets no service label',
      ),
    );
  });

  it('needs a reason for a job of one file only, and drops a reason that is no longer true', () => {
    const extra = `${AWS}  - job_name: freshness
    static_configs:
      - targets: [freshness-exporter:9405]
    relabel_configs:
      - target_label: env
        replacement: staging
      - source_labels: [job]
        target_label: service
`;
    assert.deepEqual(prometheusDrift(local(LOCAL), aws(extra), NONE), [
      'job freshness is only in aws.yml',
    ]);
    assert.deepEqual(
      prometheusDrift(local(LOCAL), aws(extra), { ...NONE, onlyAws: { freshness: 'S5-11' } }),
      [],
    );
    assert.deepEqual(
      prometheusDrift(local(LOCAL), aws(AWS), { ...NONE, onlyAws: { freshness: 'S5-11' } }),
      ['job freshness is listed as only in aws.yml, but it is not'],
    );
  });
});

describe('observability/prometheus of this repository (D55)', () => {
  const root = new URL('../../../', import.meta.url);
  const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
  const awsText = read('observability/prometheus/prometheus.aws.yml');

  it('prometheus.aws.yml does not drift from prometheus.yml', () => {
    const problems = prometheusDrift(
      {
        file: 'prometheus.yml',
        text: read('observability/prometheus/prometheus.yml'),
        env: 'local',
        retention: '7d',
      },
      { file: 'prometheus.aws.yml', text: awsText, env: 'staging', retention: '30d' },
      {
        onlyLocal: {},
        onlyAws: {
          'node-monitoring':
            'node_exporter of the monitoring host itself; locally job node already is the one machine',
          freshness:
            'freshness-exporter (S5-11) runs on the monitoring host only, against CloudFront',
        },
        serviceRelabelDiffers: {
          'blackbox-gateway':
            'locally the target file may name the probed service (__probe_service); CloudFront probes have none',
          'blackbox-healthz':
            'locally the target file names the probed service; on AWS ec2_sd gives only the port',
        },
      },
    );
    assert.deepEqual(problems, []);
  });

  it('scrapes node_exporter of the monitoring host and the freshness-exporter', () => {
    const doc = parseYamlSubset(awsText);
    const jobs =
      isYamlMap(doc) && Array.isArray(doc['scrape_configs']) ? doc['scrape_configs'] : [];
    const targetsOf = (name: string) =>
      JSON.stringify(jobs.find((job) => isYamlMap(job) && job['job_name'] === name));
    assert.match(targetsOf('node-monitoring'), /node-exporter:9100/);
    assert.match(targetsOf('freshness'), /freshness-exporter:9405/);
  });
});
