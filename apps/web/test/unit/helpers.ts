import { createLogger, createMetrics, type Logger, type Metrics } from '@flashmart/telemetry';

export interface MemoryLogger {
  logger: Logger;
  /** Every line written so far, parsed. */
  lines: () => Record<string, unknown>[];
  /** The raw text, to check that a secret never appears. */
  text: () => string;
}

export function memoryLogger(): MemoryLogger {
  const written: string[] = [];
  const logger = createLogger({
    service: 'web',
    env: 'local',
    version: '1.2.3',
    destination: { write: (line: string) => written.push(line) },
  });
  return {
    logger,
    lines: () => written.map((line) => JSON.parse(line) as Record<string, unknown>),
    text: () => written.join(''),
  };
}

export function testMetrics(): Metrics {
  return createMetrics({ version: '1.2.3', commit: 'abc1234', defaultMetrics: false });
}

/** Value of the series of `name` whose labels include `labels` (0 when absent). */
export async function seriesValue(
  metrics: Metrics,
  name: string,
  labels: Record<string, string> = {},
): Promise<number> {
  const text = await metrics.registry.metrics();
  const wanted = Object.entries(labels).map(([key, value]) => `${key}="${value}"`);
  const line = text
    .split('\n')
    .find(
      (l) =>
        (l.startsWith(`${name}{`) || l.startsWith(`${name} `)) &&
        wanted.every((pair) => l.includes(pair)),
    );
  return line === undefined ? 0 : Number(line.slice(line.lastIndexOf(' ') + 1));
}
