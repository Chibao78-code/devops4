// Starts the api in-process on a free port, wired like src/main.ts but against the test database.
import { JobProducer } from '@flashmart/jobs';
import {
  closeServer,
  createLogger,
  createMetrics,
  listen,
  type Logger,
  type Metrics,
} from '@flashmart/telemetry';
import type { Redis } from 'ioredis';
import { createServer } from 'node:http';
import type { Pool } from 'pg';
import { createApp } from '../../src/app.ts';
import { Catalog } from '../../src/catalog.ts';
import { createDatabase, createPool } from '../../src/db/client.ts';
import { runMigrations } from '../../src/db/migrate.ts';
import { seed } from '../../src/db/seed.ts';
import { createApiMetrics } from '../../src/metrics.ts';
import { Orders } from '../../src/orders.ts';
import { PaymentClient } from '../../src/payment-client.ts';
import { Payments } from '../../src/payments.ts';
import { closeRedis, createRedis, redisReady } from '../../src/redis.ts';
import {
  createDatabaseIfMissing,
  TEST_DATABASE,
  TEST_HMAC_SECRET,
  TEST_REDIS_URL,
  testDatabaseConfig,
  truncateAll,
} from './harness.ts';

export const silentLogger = createLogger({
  service: 'api',
  env: 'local',
  version: 'test',
  level: 'silent',
});

export interface MemoryLogger {
  logger: Logger;
  lines(): Record<string, unknown>[];
  /** Lines whose `event` field is `event`. */
  events(event: string): Record<string, unknown>[];
}

/** A logger that keeps every line in memory, so tests can check the events of spec section 7. */
export function memoryLogger(service = 'api'): MemoryLogger {
  const written: string[] = [];
  const logger = createLogger({
    service,
    env: 'local',
    version: 'test',
    level: 'info',
    destination: { write: (line: string) => written.push(line) },
  });
  const lines = () => written.map((line) => JSON.parse(line) as Record<string, unknown>);
  return {
    logger,
    lines,
    events: (event) => lines().filter((line) => line['event'] === event),
  };
}

/** Creates flashmart_test if needed, applies migrations, empties it and seeds it. */
export async function prepareDatabase(): Promise<void> {
  await createDatabaseIfMissing(TEST_DATABASE);
  const pool = createPool(testDatabaseConfig(), silentLogger, 'flashmart-api-test');
  try {
    await runMigrations(pool);
    await truncateAll(pool);
    await seed(createDatabase(pool));
  } finally {
    await pool.end();
  }
}

export interface TestApi {
  url: string;
  metrics: Metrics;
  pool: Pool;
  redis: Redis;
  close(): Promise<void>;
}

export interface StartOptions {
  /** Defaults to Redis database 15. Point it at a closed port to simulate Redis being down. */
  redisUrl?: string;
  /** A pool owned by the caller, e.g. an ended one to simulate PostgreSQL failing. */
  pool?: Pool;
  /** Where POST /sessions goes. Defaults to a closed port: tests that order pass a gateway. */
  paymentBaseUrl?: string;
  paymentTimeoutMs?: number;
  /** Defaults to a silent logger. Pass memoryLogger().logger to check log events. */
  logger?: Logger;
}

export async function startApi(options: StartOptions = {}): Promise<TestApi> {
  const logger = options.logger ?? silentLogger;
  const metrics = createMetrics({ version: 'test', commit: 'test', defaultMetrics: false });
  const pool = options.pool ?? createPool(testDatabaseConfig(), silentLogger, 'flashmart-api-test');
  const redis = createRedis(options.redisUrl ?? TEST_REDIS_URL, silentLogger);
  if (options.redisUrl === undefined) {
    await redisReady(redis);
  }
  const apiMetrics = createApiMetrics(metrics.registry, pool);
  // Real BullMQ queues on the test Redis, like src/main.ts: jobs land in Redis database 15.
  const jobs = new JobProducer({ connection: redis, logger, registry: metrics.registry });
  const db = createDatabase(pool);
  const app = createApp({
    logger,
    metrics,
    catalog: new Catalog({ db, redis, metrics: apiMetrics, logger }),
    orders: new Orders({
      db,
      metrics: apiMetrics,
      logger,
      payments: new PaymentClient({
        baseUrl: options.paymentBaseUrl ?? 'http://127.0.0.1:1',
        timeoutMs: options.paymentTimeoutMs ?? 2_000,
        metrics,
      }),
      jobs,
    }),
    payments: new Payments({
      db,
      metrics: apiMetrics,
      logger,
      secret: TEST_HMAC_SECRET,
      jobs,
    }),
  });
  const server = createServer(app);
  const { port } = await listen(server, 0, '127.0.0.1');
  return {
    url: `http://127.0.0.1:${port}`,
    metrics,
    pool,
    redis,
    async close() {
      await closeServer(server);
      await jobs.close();
      await closeRedis(redis);
      if (options.pool === undefined) await pool.end();
    },
  };
}

/** Empties Redis database 15. Refuses any other database. */
export async function clearTestRedis(redis: Redis): Promise<void> {
  if (redis.options.db !== 15) {
    throw new Error(`refusing to flush Redis database ${redis.options.db}: tests only use 15`);
  }
  await redis.flushdb();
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
