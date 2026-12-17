import { createLogger, type Logger } from '../src/logger.ts';
import { createMetrics, type Metrics } from '../src/metrics.ts';

export interface MemoryLogger {
  logger: Logger;
  /** Every line written so far, parsed. */
  lines: () => Record<string, unknown>[];
}

export function memoryLogger(level = 'info'): MemoryLogger {
  const written: string[] = [];
  const logger = createLogger({
    service: 'test-service',
    env: 'local',
    version: '1.2.3',
    level,
    destination: { write: (line: string) => written.push(line) },
  });
  return {
    logger,
    lines: () => written.map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

export function testMetrics(): Metrics {
  return createMetrics({ version: '1.2.3', commit: 'abc1234', defaultMetrics: false });
}

/**
 * Value of the first series of `name` whose labels include `labels`, or undefined when there is none.
 * Histogram series are addressed by their full name, e.g. `<histogram>_count`.
 */
export async function seriesValue(
  metrics: Metrics,
  name: string,
  labels: Record<string, string> = {},
): Promise<number | undefined> {
  const baseName = name.replace(/_(count|sum|bucket)$/, '');
  const metric =
    metrics.registry.getSingleMetric(name) ?? metrics.registry.getSingleMetric(baseName);
  if (metric === undefined) {
    throw new Error(`metric ${name} is not registered`);
  }
  const { values } = await metric.get();
  const match = values.find((value) => {
    const valueWithName = value as { metricName?: string };
    if (valueWithName.metricName !== undefined && valueWithName.metricName !== name) {
      return false;
    }
    return Object.entries(labels).every(
      ([key, expected]) => String((value.labels as Record<string, unknown>)[key]) === expected,
    );
  });
  return match?.value;
}
