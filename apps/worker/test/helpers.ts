// Helpers shared by the worker's unit and integration tests.
import { createLogger, createMetrics, type Logger, type Metrics } from '@flashmart/telemetry';
import type { Job } from 'bullmq';
import type { Pool } from 'pg';
import { createWorkerMetrics, type WorkerMetrics } from '../src/metrics.ts';

export interface MemoryLogger {
  logger: Logger;
  /** Every line written so far, parsed. */
  lines: () => Record<string, unknown>[];
  /** Lines whose `event` is `event`. */
  events: (event: string) => Record<string, unknown>[];
}

export function memoryLogger(level = 'debug'): MemoryLogger {
  const written: string[] = [];
  const logger = createLogger({
    service: 'worker',
    env: 'local',
    version: 'test',
    level,
    destination: { write: (line: string) => written.push(line) },
  });
  const lines = () => written.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { logger, lines, events: (event) => lines().filter((line) => line['event'] === event) };
}

export interface TestMetrics {
  metrics: Metrics;
  workerMetrics: WorkerMetrics;
}

/** Shared and worker metrics on one registry, without the Node.js runtime metrics. */
export function testMetrics(pool: Pool = { totalCount: 0, idleCount: 0, waitingCount: 0 } as Pool) {
  const metrics = createMetrics({ version: 'test', commit: 'test', defaultMetrics: false });
  return { metrics, workerMetrics: createWorkerMetrics(metrics.registry, pool) };
}

/** Value of the first series of `name` whose labels include `labels`. Histograms: `<name>_count`. */
export async function seriesValue(
  metrics: Metrics,
  name: string,
  labels: Record<string, string> = {},
): Promise<number | undefined> {
  const metric =
    metrics.registry.getSingleMetric(name) ??
    metrics.registry.getSingleMetric(name.replace(/_(count|sum|bucket)$/, ''));
  if (metric === undefined) throw new Error(`metric ${name} is not registered`);
  const { values } = await metric.get();
  return values.find((value) => {
    const metricName = (value as { metricName?: string }).metricName;
    if (metricName !== undefined && metricName !== name) return false;
    const actual = value.labels as Record<string, unknown>;
    return Object.entries(labels).every(([key, expected]) => String(actual[key]) === expected);
  })?.value;
}

/** The fields of a BullMQ job the worker reads, for unit tests that do not need Redis. */
export function fakeJob(
  data: unknown,
  options: { attempts?: number; attemptsMade?: number; id?: string } = {},
): Job {
  return {
    id: options.id ?? '42',
    data,
    opts: { attempts: options.attempts ?? 1 },
    attemptsMade: options.attemptsMade ?? 0,
  } as unknown as Job;
}
