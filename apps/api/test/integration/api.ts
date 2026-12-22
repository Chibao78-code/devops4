// Starts the api in-process on a free port, wired like src/main.ts but against the test database.
import { JobProducer, type QueueClient, type QueueName } from '@flashmart/jobs';
import {
  Chaos,
  closeServer,
  createInternalServer,
  createLogger,
  createMetrics,
  Health,
  listen,
  type Logger,
  type Metrics,
} from '@flashmart/telemetry';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { createServer } from 'node:http';
import type { Pool } from 'pg';
import { AdminAuth } from '../../src/admin-auth.ts';
import { AdminProducts } from '../../src/admin-products.ts';
import { createApp } from '../../src/app.ts';
import {
  apiFaults,
  userIdLabel,
  variantFaults,
  type ChaosVariant,
} from '../../src/chaos-variant.ts';
import { ApiChaos } from '../../src/chaos.ts';
import { Catalog } from '../../src/catalog.ts';
import {
  ClientIpResolver,
  DEFAULT_TRUSTED_PROXY_CIDRS,
  parseCidrList,
  type ClientIpHeader,
} from '../../src/client-ip.ts';
import { createDatabase, createPool } from '../../src/db/client.ts';
import { runMigrations } from '../../src/db/migrate.ts';
import { seed } from '../../src/db/seed.ts';
import { createApiMetrics } from '../../src/metrics.ts';
import { Orders } from '../../src/orders.ts';
import { PaymentClient } from '../../src/payment-client.ts';
import { Payments } from '../../src/payments.ts';
import { RateLimits, type RateLimitConfig } from '../../src/rate-limit.ts';
import { StockGate } from '../../src/stock-gate.ts';
import { closeRedis, createRedis, redisReady } from '../../src/redis.ts';
import {
  createDatabaseIfMissing,
  TEST_DATABASE,
  TEST_HMAC_SECRET,
  FIXTURE_JWT_SECRET,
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
  /** The internal port (/metrics, /internal/chaos). */
  internalUrl: string;
  metrics: Metrics;
  pool: Pool;
  redis: Redis;
  apiChaos: ApiChaos;
  close(): Promise<void>;
}

/** The defaults of S1-08 section 2.1, so every test runs with the production numbers unless it says otherwise. */
export const DEFAULT_RATE_LIMITS: RateLimitConfig = {
  windowSeconds: 60,
  ordersPerCustomer: 10,
  ordersPerIp: 1_200,
  loginPerIp: 5,
};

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
  /** Small limits and windows, as RATE_LIMIT_* would set them (S1-08 section 7). */
  rateLimits?: Partial<RateLimitConfig>;
  /** TRUSTED_PROXY_CIDRS; defaults to loopback, so the test client is a trusted proxy. */
  trustedProxyCidrs?: string;
  clientIpHeader?: ClientIpHeader;
  jwtSecret?: string;
  /**
   * Wraps each BullMQ queue the api adds jobs to, e.g. to refuse some adds while the others still
   * reach Redis database 15 (D12).
   */
  wrapQueue?: (queue: QueueClient, name: QueueName) => QueueClient;
  /** CHAOS_ENABLED and APP_ENV of the test api; chaos is disabled by default, like in .env.example. */
  chaos?: {
    enabled: boolean;
    appEnv?: 'local' | 'staging' | 'production';
    /** CHAOS_VARIANT of a game day image (src/chaos-variant.ts). */
    variant?: ChaosVariant;
  };
  /** STOCK_GATE_ENABLED=true with this TTL (GD-1 action item, src/stock-gate.ts). */
  stockGate?: { ttlSeconds: number };
}

/** CHAOS_TOKEN of the test api: a fixture, not a real secret. */
export const FIXTURE_CHAOS_TOKEN = 'chaos-fixture-'.repeat(2);

export async function startApi(options: StartOptions = {}): Promise<TestApi> {
  const logger = options.logger ?? silentLogger;
  const metrics = createMetrics({ version: 'test', commit: 'test', defaultMetrics: false });
  const pool = options.pool ?? createPool(testDatabaseConfig(), silentLogger, 'flashmart-api-test');
  const redis = createRedis(options.redisUrl ?? TEST_REDIS_URL, silentLogger);
  if (options.redisUrl === undefined) {
    await redisReady(redis);
  }
  const apiMetrics = createApiMetrics(metrics.registry, pool);
  // The chaos switches like src/main.ts (disabled unless the test enables them).
  const variant = options.chaos?.variant;
  const chaos = new Chaos({
    faults: apiFaults(variant),
    initial: variantFaults(variant),
    appEnv: options.chaos?.appEnv ?? 'local',
    chaosEnabled: options.chaos?.enabled ?? false,
    token: FIXTURE_CHAOS_TOKEN,
    metrics,
    logger,
  });
  const apiChaos = new ApiChaos({ chaos, pool, logger });
  apiChaos.wrapRedis(redis);
  const httpLabels = userIdLabel(variant, metrics, chaos);
  // Real BullMQ queues on the test Redis, like src/main.ts: jobs land in Redis database 15.
  const { wrapQueue } = options;
  const jobs = new JobProducer({
    connection: redis,
    logger,
    registry: metrics.registry,
    ...(wrapQueue === undefined
      ? {}
      : {
          createQueue: (name: QueueName) => wrapQueue(new Queue(name, { connection: redis }), name),
        }),
  });
  const db = createDatabase(pool);
  const stockGate =
    options.stockGate === undefined
      ? undefined
      : new StockGate({
          redis,
          db,
          metrics: apiMetrics,
          logger,
          ttlSeconds: options.stockGate.ttlSeconds,
        });
  const limits = new RateLimits({
    redis,
    metrics: apiMetrics,
    logger,
    config: { ...DEFAULT_RATE_LIMITS, ...options.rateLimits },
  });
  const trusted = parseCidrList(options.trustedProxyCidrs ?? DEFAULT_TRUSTED_PROXY_CIDRS);
  if (trusted === undefined) throw new Error('trustedProxyCidrs is not a CIDR list');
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
      limits,
      chaos: apiChaos,
      ...(stockGate === undefined ? {} : { stockGate }),
    }),
    payments: new Payments({
      db,
      metrics: apiMetrics,
      logger,
      secret: TEST_HMAC_SECRET,
      jobs,
    }),
    adminAuth: new AdminAuth({
      db,
      metrics: apiMetrics,
      logger,
      limits,
      jwtSecret: options.jwtSecret ?? FIXTURE_JWT_SECRET,
    }),
    adminProducts: new AdminProducts({ db, redis, metrics: apiMetrics, logger, jobs }),
    clientIp: new ClientIpResolver(trusted, options.clientIpHeader ?? 'x-forwarded-for'),
    chaos: apiChaos,
    ...(httpLabels === undefined ? {} : { httpLabels }),
  });
  const server = createServer(app);
  const { port } = await listen(server, 0, '127.0.0.1');
  const internal = createInternalServer({ metrics, health: new Health(), logger, chaos });
  const internalPort = (await listen(internal, 0, '127.0.0.1')).port;
  return {
    url: `http://127.0.0.1:${port}`,
    internalUrl: `http://127.0.0.1:${internalPort}`,
    metrics,
    pool,
    redis,
    apiChaos,
    async close() {
      await closeServer(server);
      await closeServer(internal);
      apiChaos.close();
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
