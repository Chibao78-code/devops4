// api entry point: wires configuration, PostgreSQL, Redis, telemetry and the HTTP servers.
//   npm run dev -w @flashmart/api     (reads ../../.env, restarts on change)
import { JobProducer } from '@flashmart/jobs';
import {
  Chaos,
  closeServer,
  createInternalServer,
  createLogger,
  createMetrics,
  exitOnFatalErrors,
  GracefulShutdown,
  Health,
  listen,
  loadConfigOrExit,
} from '@flashmart/telemetry';
import { createServer } from 'node:http';
import { AdminAuth } from './admin-auth.ts';
import { AdminProducts } from './admin-products.ts';
import { createApp } from './app.ts';
import { apiFaults, userIdLabel, variantFaults } from './chaos-variant.ts';
import { ApiChaos } from './chaos.ts';
import { Catalog } from './catalog.ts';
import { ClientIpResolver } from './client-ip.ts';
import { apiEnv } from './config.ts';
import { createDatabase, createPool } from './db/client.ts';
import { createApiMetrics } from './metrics.ts';
import { Orders } from './orders.ts';
import { PaymentClient } from './payment-client.ts';
import { Payments } from './payments.ts';
import { RateLimits } from './rate-limit.ts';
import { closeRedis, createRedis } from './redis.ts';
import { StockGate } from './stock-gate.ts';

const config = loadConfigOrExit(apiEnv, 'api');
const logger = createLogger({
  service: 'api',
  env: config.APP_ENV,
  version: config.VERSION,
  level: config.LOG_LEVEL,
});
exitOnFatalErrors(logger);

const metrics = createMetrics({ version: config.VERSION, commit: config.GIT_SHA });
const pool = createPool(config, logger, 'flashmart-api');
const db = createDatabase(pool);
const redis = createRedis(config.REDIS_URL, logger);
const apiMetrics = createApiMetrics(metrics.registry, pool);
// Game day switches (architecture.md section 8): inert unless CHAOS_ENABLED=true outside production.
// A game day image (CHAOS_VARIANT) starts with its switch on.
const chaos = new Chaos({
  faults: apiFaults(config.CHAOS_VARIANT),
  initial: variantFaults(config.CHAOS_VARIANT),
  appEnv: config.APP_ENV,
  chaosEnabled: config.CHAOS_ENABLED,
  token: config.CHAOS_TOKEN,
  metrics,
  logger,
});
const apiChaos = new ApiChaos({ chaos, pool, logger });
apiChaos.wrapRedis(redis);
apiChaos.startMemoryLeak();
const httpLabels = userIdLabel(config.CHAOS_VARIANT, metrics, chaos);
// Jobs for the worker go to the same Redis as the cache (architecture.md section 6), added after
// each transaction commits; a failure is logged and counted, never returned (TL decision D12).
const jobs = new JobProducer({ connection: redis, logger, registry: metrics.registry });
// Fixed windows in the same Redis; when Redis fails, requests go through (S1-08 BR-A26).
const limits = new RateLimits({
  redis,
  metrics: apiMetrics,
  logger,
  config: {
    windowSeconds: config.RATE_LIMIT_WINDOW_SECONDS,
    ordersPerCustomer: config.RATE_LIMIT_ORDERS_PER_CUSTOMER,
    ordersPerIp: config.RATE_LIMIT_ORDERS_PER_IP,
    loginPerIp: config.RATE_LIMIT_LOGIN_PER_IP,
  },
});

// GD-1 action item: Redis stock pre-check before checkout, off unless STOCK_GATE_ENABLED=true.
const stockGate = config.STOCK_GATE_ENABLED
  ? new StockGate({
      redis,
      db,
      metrics: apiMetrics,
      logger,
      ttlSeconds: config.STOCK_GATE_TTL_SECONDS,
    })
  : undefined;

const health = new Health({
  postgres: () => pool.query('SELECT 1'),
  redis: () => redis.ping(),
});

const app = createApp({
  logger,
  metrics,
  catalog: new Catalog({ db, redis, metrics: apiMetrics, logger }),
  orders: new Orders({
    db,
    metrics: apiMetrics,
    logger,
    payments: new PaymentClient({
      baseUrl: config.PAYMENT_BASE_URL,
      timeoutMs: config.PAYMENT_TIMEOUT_MS,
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
    secret: config.PAYMENT_HMAC_SECRET,
    jobs,
  }),
  adminAuth: new AdminAuth({
    db,
    metrics: apiMetrics,
    logger,
    limits,
    jwtSecret: config.JWT_SECRET,
  }),
  adminProducts: new AdminProducts({ db, redis, metrics: apiMetrics, logger, jobs }),
  clientIp: new ClientIpResolver(config.TRUSTED_PROXY_CIDRS, config.CLIENT_IP_HEADER),
  chaos: apiChaos,
  ...(httpLabels === undefined ? {} : { httpLabels }),
});
const server = createServer(app);
const internal = createInternalServer({ metrics, health, logger, chaos });

const shutdown = new GracefulShutdown({ logger, health });
shutdown.addServer(server);
// The queues share the Redis client, so they close first.
shutdown.onCleanup('chaos', () => apiChaos.close());
shutdown.onCleanup('jobs', () => jobs.close());
shutdown.onCleanup('redis', () => closeRedis(redis));
shutdown.onCleanup('postgres', () => pool.end());
shutdown.onCleanup('internal-server', () => closeServer(internal));
shutdown.listen();

await listen(internal, config.INTERNAL_PORT, config.BIND_HOST);
await listen(server, config.PORT, config.BIND_HOST);
logger.info(
  {
    event: 'service.started',
    port: config.PORT,
    internal_port: config.INTERNAL_PORT,
    chaos_enabled: chaos.enabled,
  },
  'api started',
);
