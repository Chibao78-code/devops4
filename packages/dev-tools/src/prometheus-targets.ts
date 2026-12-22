// Prometheus scrape jobs and their file_sd target files (plan S2-01, observability/README.md).
// observability/prometheus/prometheus.yml defines every job, its target labels and its limits, and
// reads the addresses of job <job> from targets/<job>.json. The committed modes (file_sd/dev,
// file_sd/full) differ only in those addresses. For a prometheus binary on a developer machine,
// renderTargets() writes targets/ from a committed mode with other addresses, so the jobs, labels and
// limits of that run are exactly the committed ones.

/** One entry of a file_sd JSON file. */
export interface TargetGroup {
  targets: string[];
  labels?: Record<string, string>;
}

/** Target groups by job name. */
export type TargetFiles = Map<string, TargetGroup[]>;

export const MODES = ['dev', 'full'] as const;
export type Mode = (typeof MODES)[number];

/** A scrape job of prometheus.yml, as far as these checks need it. */
export interface ScrapeJob {
  name: string;
  /** Files of its file_sd_configs, relative to prometheus.yml. */
  files: string[];
  sampleLimit: number | undefined;
  labelLimit: number | undefined;
}

const JOB_START = /^ {2}- job_name:\s*['"]?([^'"\s#]+)/;
const FILES = /^\s*-?\s*files:\s*\[([^\]]*)\]/;
const LIMIT = /^ {4}(sample_limit|label_limit):\s*(\d+)\s*(?:#.*)?$/;

/**
 * The scrape jobs of a prometheus.yml written like the repository's: `scrape_configs:` at the top
 * level, `  - job_name:` items, job settings indented by four spaces and `files: [a, b]` on one line.
 * Not a YAML parser: promtool checks the file itself, this only reads what the repo tests compare.
 */
export function scrapeJobs(configText: string): ScrapeJob[] {
  const lines = configText.split(/\r?\n/);
  const start = lines.findIndex((line) => /^scrape_configs:\s*(#.*)?$/.test(line));
  if (start === -1) return [];
  const jobs: ScrapeJob[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line) && !line.startsWith('#')) break;
    const job = JOB_START.exec(line);
    if (job?.[1] !== undefined) {
      jobs.push({ name: job[1], files: [], sampleLimit: undefined, labelLimit: undefined });
      continue;
    }
    const current = jobs.at(-1);
    if (current === undefined) continue;
    const files = FILES.exec(line);
    if (files?.[1] !== undefined) {
      current.files.push(
        ...files[1]
          .split(',')
          .map((file) => file.trim().replace(/^['"]|['"]$/g, ''))
          .filter((file) => file !== ''),
      );
      continue;
    }
    const limit = LIMIT.exec(line);
    if (limit?.[1] !== undefined && limit[2] !== undefined) {
      if (limit[1] === 'sample_limit') current.sampleLimit = Number(limit[2]);
      else current.labelLimit = Number(limit[2]);
    }
  }
  return jobs;
}

/** `host:port` with a port from 1 to 65535; the host is a name, an IPv4 address or [IPv6]. */
export function isAddress(value: string): boolean {
  const match = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+):(\d{1,5})$/.exec(value);
  if (match?.[2] === undefined) return false;
  const port = Number(match[2]);
  return port >= 1 && port <= 65535;
}

/** Parses one file_sd JSON file; throws with the reason when Prometheus would reject it. */
export function parseTargetFile(text: string): TargetGroup[] {
  const data: unknown = JSON.parse(text);
  if (!Array.isArray(data)) throw new Error('expected a JSON array of target groups');
  return data.map((entry: unknown, index) => {
    if (typeof entry !== 'object' || entry === null) {
      throw new Error(`group ${index}: expected an object`);
    }
    const { targets, labels, ...rest } = entry as Record<string, unknown>;
    if (Object.keys(rest).length > 0) {
      throw new Error(`group ${index}: unknown field(s) ${Object.keys(rest).join(', ')}`);
    }
    if (!Array.isArray(targets) || !targets.every((t) => typeof t === 'string' && isAddress(t))) {
      throw new Error(`group ${index}: targets must be a list of host:port`);
    }
    const group: TargetGroup = { targets: targets as string[] };
    if (labels !== undefined) {
      if (
        typeof labels !== 'object' ||
        labels === null ||
        !Object.values(labels).every((v) => typeof v === 'string')
      ) {
        throw new Error(`group ${index}: labels must map names to strings`);
      }
      group.labels = labels as Record<string, string>;
    }
    return group;
  });
}

export interface RenderOptions {
  /**
   * New addresses by job. They replace the targets of every group of the job, which keeps its labels;
   * a job with several groups and as many addresses gives one address to each group, in order.
   */
  set: Map<string, string[]>;
  /**
   * Labels to set on every group of a job, by job. For the probe jobs, whose groups carry the address
   * of blackbox_exporter as the label __blackbox_exporter (observability/README.md, S4-08).
   */
  labels?: Map<string, Record<string, string>>;
  /** Jobs that cannot run here: their file gets no target, so the job exists with 0 targets. */
  skip: Set<string>;
}

/** The target files of `source` with the addresses of `options`. Jobs not named keep theirs. */
export function renderTargets(
  source: TargetFiles,
  options: RenderOptions,
): { files: TargetFiles; problems: string[] } {
  const problems: string[] = [];
  for (const job of [...options.set.keys(), ...options.skip]) {
    if (!source.has(job))
      problems.push(`unknown job "${job}" (jobs: ${[...source.keys()].join(', ')})`);
  }
  for (const job of options.skip) {
    if (options.set.has(job)) problems.push(`job "${job}" is both set and skipped`);
  }
  for (const [job, addresses] of options.set) {
    for (const address of addresses) {
      if (!isAddress(address)) problems.push(`${job}: "${address}" is not host:port`);
    }
  }
  const files: TargetFiles = new Map();
  for (const [job, groups] of source) {
    const addresses = options.set.get(job);
    if (options.skip.has(job)) {
      files.set(job, []);
    } else if (addresses !== undefined) {
      // As many addresses as groups: one each, in order (the /healthz probes, one group per
      // service). Otherwise every group gets every address (one gateway, several paths).
      const pairwise = groups.length > 1 && addresses.length === groups.length;
      files.set(
        job,
        groups.map((group, index) => {
          const targets = pairwise ? [addresses[index] as string] : addresses;
          return group.labels !== undefined ? { targets, labels: group.labels } : { targets };
        }),
      );
    } else {
      files.set(job, groups);
    }
  }
  for (const [job, labels] of options.labels ?? []) {
    const groups = files.get(job);
    if (groups === undefined) {
      problems.push(`--label: unknown job "${job}"`);
      continue;
    }
    files.set(
      job,
      groups.map((group) => ({ ...group, labels: { ...(group.labels ?? {}), ...labels } })),
    );
  }
  return { files, problems };
}

export interface CliOptions extends RenderOptions {
  mode: Mode;
  out: string;
}

export const DEFAULT_OUT = 'observability/prometheus/targets';

/**
 * `--mode dev|full [--set <job>=<host:port>[,<host:port>...]]... [--skip <job>]...`
 * `[--label <job>:<name>=<value>]... [--out <dir>]`.
 * A job named in several --set flags gets all their addresses.
 */
export function parseArgs(argv: string[]): { options?: CliOptions; problems: string[] } {
  const problems: string[] = [];
  let mode: string | undefined;
  let out = DEFAULT_OUT;
  const set = new Map<string, string[]>();
  const skip = new Set<string>();
  const labels = new Map<string, Record<string, string>>();
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!['--mode', '--set', '--skip', '--label', '--out'].includes(flag ?? '')) {
      problems.push(`unknown argument "${flag}"`);
      continue;
    }
    if (value === undefined || value.startsWith('--')) {
      problems.push(`${flag} needs a value`);
      continue;
    }
    i++;
    if (flag === '--mode') mode = value;
    else if (flag === '--out') out = value;
    else if (flag === '--skip') skip.add(value);
    else if (flag === '--label') {
      const match = /^([^:=\s]+):([A-Za-z_][A-Za-z0-9_]*)=(.+)$/.exec(value);
      if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) {
        problems.push(`--label ${value}: expected <job>:<name>=<value>`);
        continue;
      }
      labels.set(match[1], { ...(labels.get(match[1]) ?? {}), [match[2]]: match[3] });
    } else {
      const eq = value.indexOf('=');
      if (eq <= 0 || eq === value.length - 1) {
        problems.push(`--set ${value}: expected <job>=<host:port>[,<host:port>...]`);
        continue;
      }
      const job = value.slice(0, eq);
      const addresses = value
        .slice(eq + 1)
        .split(',')
        .map((a) => a.trim());
      set.set(job, [...(set.get(job) ?? []), ...addresses]);
    }
  }
  if (mode === undefined) problems.push(`--mode is required (${MODES.join(' or ')})`);
  else if (!(MODES as readonly string[]).includes(mode)) {
    problems.push(`--mode must be ${MODES.join(' or ')}, not "${mode}"`);
  }
  if (problems.length > 0) return { problems };
  return { options: { mode: mode as Mode, out, set, skip, labels }, problems };
}

/** The text Prometheus reads, with a final newline. */
export function formatTargetFile(groups: TargetGroup[]): string {
  return `${JSON.stringify(groups, null, 2)}\n`;
}
