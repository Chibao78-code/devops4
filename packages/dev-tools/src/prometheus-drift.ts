// TL decision D55: observability/prometheus/prometheus.aws.yml (monitoring host) must not drift from
// prometheus.yml (local). Target discovery and the value of env differ on purpose; everything the
// rules, dashboards and limits rely on must be the same: the global block, the rule files, the
// alerting block apart from discovery, and for every job of both files its limits, scrape settings,
// metric_relabel_configs and the relabel rules that set env and service. A job of one file only, or
// a job whose service relabeling differs, must be listed with a reason. Used by
// packages/dev-tools/test/prometheus-drift.test.ts (npm test).

import { isYamlMap, parseYamlSubset, type YamlMap, type YamlValue } from './yaml-subset.ts';

export interface DriftSide {
  /** File name, for the messages. */
  file: string;
  text: string;
  /** Value every job must give the env label. */
  env: string;
  /** storage.tsdb.retention.time expected in this file (D50). */
  retention: string;
}

export interface DriftOptions {
  /** Jobs that exist only in this file, with the reason. */
  onlyLocal: Record<string, string>;
  onlyAws: Record<string, string>;
  /** Shared jobs whose service relabeling differs, with the reason. */
  serviceRelabelDiffers: Record<string, string>;
}

/** Settings of a job that must be equal in both files. */
const JOB_KEYS = [
  'sample_limit',
  'label_limit',
  'label_name_length_limit',
  'label_value_length_limit',
  'target_limit',
  'body_size_limit',
  'scrape_interval',
  'scrape_timeout',
  'metrics_path',
  'params',
  'scheme',
  'honor_labels',
  'honor_timestamps',
  'metric_relabel_configs',
] as const;

const DISCOVERY = /(_sd_configs|^static_configs)$/;

function map(value: YamlValue | undefined): YamlMap {
  return isYamlMap(value) ? value : {};
}

function list(value: YamlValue | undefined): YamlValue[] {
  return Array.isArray(value) ? value : [];
}

/** JSON with sorted keys, so two values compare by content. */
function canonical(value: YamlValue | undefined): string {
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isYamlMap(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function withoutDiscovery(value: YamlValue): YamlValue {
  if (!isYamlMap(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !DISCOVERY.test(key)));
}

function jobs(doc: YamlMap): Map<string, YamlMap> {
  const out = new Map<string, YamlMap>();
  for (const job of list(doc['scrape_configs'])) {
    if (isYamlMap(job) && typeof job['job_name'] === 'string') out.set(job['job_name'], job);
  }
  return out;
}

function relabelsOf(job: YamlMap, label: string): YamlValue[] {
  return list(job['relabel_configs']).filter((rule) => map(rule)['target_label'] === label);
}

function sideProblems(side: DriftSide, doc: YamlMap): string[] {
  const problems: string[] = [];
  const retention = map(map(map(doc['storage'])['tsdb'])['retention'])['time'];
  if (retention !== side.retention) {
    problems.push(
      `${side.file}: retention ${typeof retention === 'string' ? retention : canonical(retention)}, expected ${side.retention}`,
    );
  }
  for (const [name, job] of jobs(doc)) {
    const env = relabelsOf(job, 'env');
    const value = env.length === 1 ? map(env[0])['replacement'] : undefined;
    if (value !== side.env) {
      problems.push(`${side.file}: job ${name} must set env to ${side.env} with one relabel rule`);
    }
    if (relabelsOf(job, 'service').length === 0) {
      problems.push(`${side.file}: job ${name} sets no service label`);
    }
  }
  return problems;
}

/** Every difference between the two files that is neither discovery nor listed in `options`. */
export function prometheusDrift(local: DriftSide, aws: DriftSide, options: DriftOptions): string[] {
  const docs = [local, aws].map((side) => map(parseYamlSubset(side.text)));
  const [localDoc = {}, awsDoc = {}] = docs;
  const problems = [...sideProblems(local, localDoc), ...sideProblems(aws, awsDoc)];
  const differs = (what: string, a: YamlValue | undefined, b: YamlValue | undefined) => {
    if (canonical(a) !== canonical(b))
      problems.push(`${what} differs between ${local.file} and ${aws.file}`);
  };

  differs('global', localDoc['global'], awsDoc['global']);
  differs('rule_files', localDoc['rule_files'], awsDoc['rule_files']);
  const alerting = (doc: YamlMap) => {
    const block = map(doc['alerting']);
    return {
      ...block,
      alertmanagers: list(block['alertmanagers']).map(withoutDiscovery),
    } as YamlValue;
  };
  differs('alerting (without discovery)', alerting(localDoc), alerting(awsDoc));

  const localJobs = jobs(localDoc);
  const awsJobs = jobs(awsDoc);
  const oneSided = (
    have: Map<string, YamlMap>,
    other: Map<string, YamlMap>,
    allowed: Record<string, string>,
    file: string,
  ) => {
    for (const name of have.keys()) {
      if (!other.has(name) && !(name in allowed)) problems.push(`job ${name} is only in ${file}`);
    }
    for (const name of Object.keys(allowed)) {
      if (!have.has(name) || other.has(name)) {
        problems.push(`job ${name} is listed as only in ${file}, but it is not`);
      }
    }
  };
  oneSided(localJobs, awsJobs, options.onlyLocal, local.file);
  oneSided(awsJobs, localJobs, options.onlyAws, aws.file);

  for (const [name, localJob] of localJobs) {
    const awsJob = awsJobs.get(name);
    if (!awsJob) continue;
    for (const key of JOB_KEYS) differs(`job ${name}: ${key}`, localJob[key], awsJob[key]);
    const service = (job: YamlMap) => relabelsOf(job, 'service') as YamlValue;
    const same = canonical(service(localJob)) === canonical(service(awsJob));
    if (!same && !(name in options.serviceRelabelDiffers)) {
      problems.push(
        `job ${name}: service relabeling differs between ${local.file} and ${aws.file}`,
      );
    }
    if (same && name in options.serviceRelabelDiffers) {
      problems.push(`job ${name}: listed with a different service relabeling, but it is the same`);
    }
  }
  return problems;
}
