// Usage: node packages/dev-tools/src/scrape-limit-target.ts --port <port> [--series <n>] [--labels <n>]
//        [--host 127.0.0.1]
// A fake scrape target for rehearsing the limits of plan S2-08 and game day GD-5: GET /metrics
// exposes <series> series of one counter with a user_id label (what a release that labels HTTP
// metrics with user ids would expose) and, with --labels, one series carrying that many labels.
// Add it next to a real target of a job (npm run prometheus:targets -- ... --set api=a,b) and that
// target alone fails once it is over the job's sample_limit or label_limit (observability/README.md).
import { createServer } from 'node:http';

export interface FakeTargetOptions {
  /** Series of flashmart_cardinality_probe_total, one per fake user_id. */
  series: number;
  /** Labels of the one series flashmart_cardinality_probe_wide (0: no such series). */
  labels: number;
}

const MAX = 1_000_000;

/** The /metrics body, in the Prometheus text format. */
export function renderExposition({ series, labels }: FakeTargetOptions): string {
  const lines = [
    '# HELP flashmart_cardinality_probe_up Always 1: the fake target answers.',
    '# TYPE flashmart_cardinality_probe_up gauge',
    'flashmart_cardinality_probe_up 1',
  ];
  if (series > 0) {
    lines.push(
      '# HELP flashmart_cardinality_probe_total Requests by user: one series per user_id, the GD-5 mistake.',
      '# TYPE flashmart_cardinality_probe_total counter',
    );
    const width = String(series).length;
    for (let i = 1; i <= series; i++) {
      lines.push(
        `flashmart_cardinality_probe_total{route="/api/orders/:id",user_id="u${String(i).padStart(width, '0')}"} ${i}`,
      );
    }
  }
  if (labels > 0) {
    const pairs = Array.from(
      { length: labels },
      (_, i) => `l${String(i + 1).padStart(2, '0')}="v"`,
    );
    lines.push(
      '# HELP flashmart_cardinality_probe_wide One series with many labels.',
      '# TYPE flashmart_cardinality_probe_wide gauge',
      `flashmart_cardinality_probe_wide{${pairs.join(',')}} 1`,
    );
  }
  return `${lines.join('\n')}\n`;
}

export interface CliOptions extends FakeTargetOptions {
  host: string;
  port: number;
}

/** `--port <1-65535> [--series <n>] [--labels <n>] [--host <ip>]`, counts from 0 to 1,000,000. */
export function parseArgs(argv: string[]): { options?: CliOptions; problems: string[] } {
  const problems: string[] = [];
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i] ?? '';
    const value = argv[i + 1];
    if (!['--port', '--series', '--labels', '--host'].includes(flag)) {
      problems.push(`unknown argument "${flag}"`);
    } else if (value === undefined) {
      problems.push(`${flag} needs a value`);
    } else {
      values.set(flag, value);
    }
  }
  const integer = (flag: string, min: number, max: number, fallback?: number): number => {
    const text = values.get(flag);
    if (text === undefined) {
      if (fallback === undefined) problems.push(`${flag} is required`);
      return fallback ?? 0;
    }
    const n = Number(text);
    if (!Number.isInteger(n) || n < min || n > max)
      problems.push(`${flag} must be ${min} to ${max}`);
    return n;
  };
  const port = integer('--port', 1, 65535);
  const series = integer('--series', 0, MAX, 0);
  const labels = integer('--labels', 0, 1000, 0);
  const host = values.get('--host') ?? '127.0.0.1';
  if (problems.length > 0) return { problems };
  return { options: { host, port, series, labels }, problems };
}

if (import.meta.main) {
  const { options, problems } = parseArgs(process.argv.slice(2));
  if (options === undefined) {
    for (const problem of problems) console.error(`error: ${problem}`);
    process.exit(2);
  }
  const body = renderExposition(options);
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/metrics') {
      res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' });
      res.end(body);
    } else {
      res.writeHead(404).end();
    }
  });
  server.listen(options.port, options.host, () => {
    console.log(
      `fake target on http://${options.host}:${options.port}/metrics: ` +
        `${options.series} series with user_id, a series with ${options.labels} labels`,
    );
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => server.close(() => process.exit(0)));
  }
}
