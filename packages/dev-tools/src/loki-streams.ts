// Usage: node packages/dev-tools/src/loki-streams.ts --loki <url> [--since <minutes>]
// The streams Loki holds for the last <since> minutes (default 15), per service, from
// /loki/api/v1/series. Plan S3-03: the count must stay flat when traffic grows, which holds as long
// as every stream carries the labels env, service and container only; ids such as request_id and
// order_id are structured metadata (observability/alloy/modules/flashmart.alloy). Exit 1 when a
// stream has another label, 2 on a usage or connection error.

/** The labels plan S3-02 allows on a log stream. */
export const STREAM_LABELS = ['env', 'service', 'container'] as const;

export interface StreamReport {
  total: number;
  /** Streams per value of the label service, sorted by service. */
  perService: [string, number][];
  problems: string[];
}

/** Counts the streams and reports every label outside STREAM_LABELS, once per label. */
export function streamReport(
  series: readonly Readonly<Record<string, string>>[],
  allowed: readonly string[] = STREAM_LABELS,
): StreamReport {
  const perService = new Map<string, number>();
  const extra = new Map<string, Set<string>>();
  for (const labels of series) {
    const service = labels['service'] ?? '(none)';
    perService.set(service, (perService.get(service) ?? 0) + 1);
    for (const name of Object.keys(labels)) {
      if (allowed.includes(name)) continue;
      const services = extra.get(name) ?? new Set<string>();
      services.add(service);
      extra.set(name, services);
    }
  }
  const problems = [...extra.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([name, services]) =>
        `label ${name} on streams of ${[...services].sort().join(', ')}: only ${allowed.join(', ')} may be labels`,
    );
  return {
    total: series.length,
    perService: [...perService.entries()].sort(([a], [b]) => a.localeCompare(b)),
    problems,
  };
}

export interface CliOptions {
  loki: string;
  sinceMinutes: number;
}

/** `--loki <http(s) url> [--since <1-10080>]`. */
export function parseArgs(argv: string[]): { options?: CliOptions; problems: string[] } {
  const problems: string[] = [];
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i] ?? '';
    const value = argv[i + 1];
    if (!['--loki', '--since'].includes(flag)) problems.push(`unknown argument "${flag}"`);
    else if (value === undefined) problems.push(`${flag} needs a value`);
    else values.set(flag, value);
  }
  const loki = values.get('--loki');
  if (loki === undefined) problems.push('--loki is required');
  else if (!/^https?:\/\/[^/\s]+\/?$/.test(loki))
    problems.push('--loki must be http(s)://host:port');
  const sinceText = values.get('--since') ?? '15';
  const sinceMinutes = Number(sinceText);
  if (!Number.isInteger(sinceMinutes) || sinceMinutes < 1 || sinceMinutes > 10080) {
    problems.push('--since must be 1 to 10080 minutes');
  }
  if (problems.length > 0 || loki === undefined) return { problems };
  return { options: { loki: loki.replace(/\/$/, ''), sinceMinutes }, problems };
}

/** The label sets of every stream with a label service in the window. */
export async function fetchSeries(
  { loki, sinceMinutes }: CliOptions,
  now: Date = new Date(),
): Promise<Record<string, string>[]> {
  const end = BigInt(now.getTime()) * 1_000_000n;
  const start = end - BigInt(sinceMinutes) * 60_000_000_000n;
  const url = new URL('/loki/api/v1/series', loki);
  url.searchParams.set('match[]', '{service=~".+"}');
  url.searchParams.set('start', String(start));
  url.searchParams.set('end', String(end));
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`${url.pathname}: HTTP ${response.status}`);
  const body = (await response.json()) as { data?: Record<string, string>[] };
  return body.data ?? [];
}

if (import.meta.main) {
  const { options, problems } = parseArgs(process.argv.slice(2));
  if (options === undefined) {
    for (const problem of problems) console.error(`error: ${problem}`);
    process.exit(2);
  }
  let series: Record<string, string>[];
  try {
    series = await fetchSeries(options);
  } catch (error) {
    console.error(
      `error: ${options.loki}: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(2);
  }
  const report = streamReport(series);
  for (const [service, count] of report.perService) console.log(`${service}: ${count} stream(s)`);
  console.log(`${report.total} stream(s) in the last ${options.sinceMinutes} minute(s)`);
  for (const problem of report.problems) console.error(`problem: ${problem}`);
  process.exit(report.problems.length > 0 ? 1 : 0);
}
