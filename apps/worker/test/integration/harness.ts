// Shared setup for the worker's integration tests: real PostgreSQL, Redis (BullMQ) and Mailpit.
// The tests own the database flashmart_test and Redis database 15: they empty both. Every helper
// refuses other databases. Point the tests at an instance with environment variables, for example
//   POSTGRES_PORT, POSTGRES_PASSWORD, TEST_REDIS_URL, TEST_SMTP_PORT, TEST_MAILPIT_URL
// The schema and the seed belong to the api (apps/api/src/db), so they are imported from there.
import { runMigrations } from '@flashmart/api/src/db/migrate.ts';
import { seed } from '@flashmart/api/src/db/seed.ts';
import { createDatabase } from '@flashmart/api/src/db/client.ts';
import type { QueueName } from '@flashmart/jobs';
import {
  closeServer,
  createInternalServer,
  Health,
  listen,
  type Metrics,
} from '@flashmart/telemetry';
import type { Redis } from 'ioredis';
import { escapeIdentifier, Pool } from 'pg';
import { createWorkerApp, type JobSettings, type WorkerApp } from '../../src/app.ts';
import { createPool, type DatabaseConfig } from '../../src/db.ts';
import type { CloudFrontPort } from '../../src/jobs/cdn-invalidation.ts';
import { createMailer, type Mailer } from '../../src/jobs/email.ts';
import type { WorkerMetrics } from '../../src/metrics.ts';
import { closeRedis, createQueueRedis, createWorkerRedis, redisReady } from '../../src/redis.ts';
import { memoryLogger, testMetrics, type MemoryLogger } from '../helpers.ts';

export const TEST_DATABASE = 'flashmart_test';
export const TEST_REDIS_URL = process.env['TEST_REDIS_URL'] ?? 'redis://127.0.0.1:6379/15';
export const TEST_SMTP_HOST = process.env['TEST_SMTP_HOST'] ?? '127.0.0.1';
export const TEST_SMTP_PORT = Number(process.env['TEST_SMTP_PORT'] ?? 1025);
export const TEST_MAILPIT_URL = process.env['TEST_MAILPIT_URL'] ?? 'http://127.0.0.1:8025';
export const TEST_REVALIDATE_TOKEN = 'integration-revalidate-token-0123';

export function testDatabaseConfig(database = TEST_DATABASE): DatabaseConfig {
  const password = process.env['POSTGRES_PASSWORD'];
  if (password === undefined || password === '') {
    throw new Error('POSTGRES_PASSWORD is not set: copy .env.example to .env, or export it.');
  }
  return {
    POSTGRES_HOST: process.env['POSTGRES_HOST'] ?? '127.0.0.1',
    POSTGRES_PORT: Number(process.env['POSTGRES_PORT'] ?? 5432),
    POSTGRES_USER: process.env['POSTGRES_USER'] ?? 'flashmart',
    POSTGRES_PASSWORD: password,
    POSTGRES_DB: database,
    DB_POOL_MAX: 10,
  };
}

const silent = memoryLogger('silent').logger;

/** Creates flashmart_test if needed, applies the api's migrations, empties it and seeds it. */
export async function prepareDatabase(): Promise<void> {
  const config = testDatabaseConfig();
  const maintenance = new Pool({
    host: config.POSTGRES_HOST,
    port: config.POSTGRES_PORT,
    user: config.POSTGRES_USER,
    password: config.POSTGRES_PASSWORD,
    database: 'postgres',
    max: 1,
  });
  try {
    const existing = await maintenance.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      TEST_DATABASE,
    ]);
    if (existing.rowCount === 0) {
      await maintenance.query(`CREATE DATABASE ${escapeIdentifier(TEST_DATABASE)}`);
    }
  } finally {
    await maintenance.end();
  }
  const pool = createPool(config, silent, 'flashmart-worker-test');
  try {
    await runMigrations(pool);
    const { rows } = await pool.query<{ name: string }>('SELECT current_database() AS name');
    if (rows[0]?.name !== TEST_DATABASE) throw new Error('refusing to empty a non-test database');
    await pool.query(
      'TRUNCATE payments, order_items, orders, flash_sales, inventory, products, admin_users',
    );
    await seed(createDatabase(pool));
  } finally {
    await pool.end();
  }
}

/** Empties Redis database 15 (BullMQ keys included). Refuses any other database. */
export async function clearTestRedis(redis: Redis): Promise<void> {
  if (redis.options.db !== 15) {
    throw new Error(`refusing to flush Redis database ${redis.options.db}: tests only use 15`);
  }
  await redis.flushdb();
}

export interface TestWorker {
  app: WorkerApp;
  pool: Pool;
  log: MemoryLogger;
  metrics: Metrics;
  workerMetrics: WorkerMetrics;
  queueRedis: Redis;
  health: Health;
  /** Base URL of the internal server (/metrics, /healthz, /readyz). */
  internalUrl: string;
  close(): Promise<void>;
}

export interface StartWorkerOptions {
  settings?: Partial<JobSettings>;
  consume?: readonly QueueName[];
  mailer?: Mailer;
  cloudfront?: CloudFrontPort;
  /** Defaults to Redis database 15. */
  redisUrl?: string;
  /** Call start() (scheduler, reconciliation, workers). Default true. */
  start?: boolean;
}

/** Builds the worker like src/main.ts, against the test database, Redis 15 and the test SMTP. */
export async function startWorker(options: StartWorkerOptions = {}): Promise<TestWorker> {
  const log = memoryLogger('debug');
  const pool = createPool(testDatabaseConfig(), log.logger, 'flashmart-worker-test');
  const { metrics, workerMetrics } = testMetrics(pool);
  const redisUrl = options.redisUrl ?? TEST_REDIS_URL;
  const workerRedis = createWorkerRedis(redisUrl, log.logger);
  const queueRedis = createQueueRedis(redisUrl, log.logger);
  const mailer =
    options.mailer ?? createMailer({ SMTP_HOST: TEST_SMTP_HOST, SMTP_PORT: TEST_SMTP_PORT });
  const settings: JobSettings = {
    EMAIL_TO: 'customer@flashmart.test',
    EMAIL_FROM: 'FlashMart <no-reply@flashmart.test>',
    WEB_REVALIDATE_URL: 'http://127.0.0.1:9401/internal/revalidate',
    REVALIDATE_TOKEN: TEST_REVALIDATE_TOKEN,
    CDN_INVALIDATION_MODE: 'log',
    CLOUDFRONT_DISTRIBUTION_ID: undefined,
    ...options.settings,
  };
  const app = createWorkerApp({
    settings,
    logger: log.logger,
    metrics,
    workerMetrics,
    pool,
    workerRedis,
    queueRedis,
    mailer,
    cloudfront: options.cloudfront,
    consume: options.consume,
  });
  const health = new Health({
    postgres: () => pool.query('SELECT 1'),
    redis: () => queueRedis.ping(),
  });
  const internal = createInternalServer({ metrics, health, logger: log.logger });
  const { port } = await listen(internal, 0, '127.0.0.1');
  if (options.redisUrl === undefined) await redisReady(queueRedis);
  if (options.start ?? true) await app.start();
  return {
    app,
    pool,
    log,
    metrics,
    workerMetrics,
    queueRedis,
    health,
    internalUrl: `http://127.0.0.1:${port}`,
    async close() {
      await app.close();
      await closeRedis(workerRedis);
      await closeRedis(queueRedis);
      mailer.close();
      await pool.end();
      await closeServer(internal);
    },
  };
}

/** Polls `check` until it returns a value other than undefined, or fails after `timeoutMs`. */
export async function waitFor<T>(
  what: string,
  check: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline)
      throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export interface MailpitMessage {
  ID: string;
  MessageID: string;
  Subject: string;
  To: { Address: string }[];
}

/** Messages in the test Mailpit whose Message-ID is `messageId` (without angle brackets). */
export async function mailpitMessages(messageId: string): Promise<MailpitMessage[]> {
  const url = new URL('/api/v1/search', TEST_MAILPIT_URL);
  url.searchParams.set('query', `message-id:"${messageId}"`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Mailpit search answered ${res.status}`);
  const { messages } = (await res.json()) as { messages: MailpitMessage[] };
  return messages.filter((message) => message.MessageID === messageId);
}

/** Raw headers of a Mailpit message. */
export async function mailpitHeaders(id: string): Promise<Record<string, string[]>> {
  const res = await fetch(new URL(`/api/v1/message/${id}/headers`, TEST_MAILPIT_URL));
  if (!res.ok) throw new Error(`Mailpit headers answered ${res.status}`);
  return (await res.json()) as Record<string, string[]>;
}
