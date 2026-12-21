// Support for the QA suites (docs/qa/test-cases-sprint-1.md). The api is wired like src/main.ts, as in
// ./api.ts, but with a logger whose lines the test can read, so tests can check log events too.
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
import { createServer as createNetServer } from 'node:net';
import { createServer } from 'node:http';
import type { Pool } from 'pg';
import { createApp } from '../../src/app.ts';
import { Catalog } from '../../src/catalog.ts';
import { createDatabase, createPool } from '../../src/db/client.ts';
import { createApiMetrics } from '../../src/metrics.ts';
import { Orders } from '../../src/orders.ts';
import { PaymentClient } from '../../src/payment-client.ts';
import { Payments } from '../../src/payments.ts';
import { closeRedis, createRedis, redisReady } from '../../src/redis.ts';
import { TEST_HMAC_SECRET, TEST_REDIS_URL, testDatabaseConfig } from './harness.ts';

export interface CapturedLogs {
  logger: Logger;
  /** Every line written so far, parsed. */
  lines(): Record<string, unknown>[];
  /** Every line written so far, as written. */
  text(): string;
}

export function captureLogs(): CapturedLogs {
  const written: string[] = [];
  const logger = createLogger({
    service: 'api',
    env: 'local',
    version: 'qa',
    destination: {
      write: (line: string) => {
        written.push(line);
      },
    },
  });
  return {
    logger,
    lines: () => written.map((line) => JSON.parse(line) as Record<string, unknown>),
    text: () => written.join(''),
  };
}

export interface QaApi {
  url: string;
  metrics: Metrics;
  pool: Pool;
  redis: Redis;
  logs: CapturedLogs;
  close(): Promise<void>;
}

export interface QaApiOptions {
  /** Defaults to Redis database 15 of the test instance. */
  redisUrl?: string;
  /** A pool owned by the caller, e.g. an ended one to simulate PostgreSQL failing. */
  pool?: Pool;
  /** Where POST /sessions goes. Defaults to a closed port. */
  paymentBaseUrl?: string;
  paymentTimeoutMs?: number;
}

export async function startQaApi(options: QaApiOptions = {}): Promise<QaApi> {
  const logs = captureLogs();
  const metrics = createMetrics({ version: 'qa', commit: 'qa', defaultMetrics: false });
  const pool = options.pool ?? createPool(testDatabaseConfig(), logs.logger, 'flashmart-api-qa');
  const redis = createRedis(options.redisUrl ?? TEST_REDIS_URL, logs.logger);
  if (options.redisUrl === undefined) {
    await redisReady(redis);
  }
  const apiMetrics = createApiMetrics(metrics.registry, pool);
  // Real BullMQ queues on the test Redis, like src/main.ts and ./api.ts (S1-07, TL decision D12).
  const jobs = new JobProducer({
    connection: redis,
    logger: logs.logger,
    registry: metrics.registry,
  });
  const db = createDatabase(pool);
  const app = createApp({
    logger: logs.logger,
    metrics,
    catalog: new Catalog({ db, redis, metrics: apiMetrics, logger: logs.logger }),
    orders: new Orders({
      db,
      metrics: apiMetrics,
      logger: logs.logger,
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
      logger: logs.logger,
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
    logs,
    async close() {
      await closeServer(server);
      // The queues share the Redis client, so they close first (as in src/main.ts).
      await jobs.close();
      await closeRedis(redis);
      if (options.pool === undefined) await pool.end();
    },
  };
}

/** A TCP port on 127.0.0.1 that nothing listens on (it was free a moment ago). */
export async function closedPort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === 'string') throw new Error('no port');
  return address.port;
}

/** A pool that has been ended: every query fails at once, like PostgreSQL refusing connections. */
export async function endedPool(): Promise<Pool> {
  const pool = createPool(
    testDatabaseConfig(),
    createLogger({ service: 'api', env: 'local', version: 'qa', level: 'silent' }),
    'flashmart-api-qa',
  );
  await pool.end();
  return pool;
}

const FORBIDDEN_LABEL_NAMES = new Set([
  'user_id',
  'customer_ref',
  'order_id',
  'request_id',
  'product_id',
  'session_id',
  'email',
  'phone',
  'url',
  'path',
  'error',
  'message',
]);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const EMAIL = /[^\s@"]+@[^\s@"]+\.[a-z]{2,}/i;

/**
 * Problems with the labels of a Prometheus text exposition (architecture.md section 7.1): label names
 * that carry ids or free text, and values that look like an id, an e-mail, a full URL or a query string.
 */
export function labelProblems(exposition: string): string[] {
  const problems: string[] = [];
  for (const line of exposition.split('\n')) {
    if (line.startsWith('#') || !line.includes('{')) continue;
    const labels = line.slice(line.indexOf('{') + 1, line.lastIndexOf('}'));
    for (const [, name = '', value = ''] of labels.matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)) {
      if (FORBIDDEN_LABEL_NAMES.has(name)) problems.push(`label name ${name}: ${line}`);
      if (UUID.test(value) || EMAIL.test(value) || value.includes('://') || value.includes('?')) {
        problems.push(`label value ${name}="${value}"`);
      }
    }
  }
  return problems;
}

/** Number of series (sample lines) of a metric family in a Prometheus text exposition. */
export function seriesCount(exposition: string, family: string): number {
  return exposition
    .split('\n')
    .filter((line) => line.startsWith(`${family}{`) || line.startsWith(`${family} `)).length;
}
