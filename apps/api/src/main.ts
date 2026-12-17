// api entry point: wires configuration, PostgreSQL, Redis, telemetry and the HTTP servers.
//   npm run dev -w @flashmart/api     (reads ../../.env, restarts on change)
import {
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
import { createApp } from './app.ts';
import { Catalog } from './catalog.ts';
import { apiEnv } from './config.ts';
import { createDatabase, createPool } from './db/client.ts';
import { createApiMetrics } from './metrics.ts';
import { Orders } from './orders.ts';
import { PaymentClient } from './payment-client.ts';
import { Payments } from './payments.ts';
import { closeRedis, createRedis } from './redis.ts';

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
  }),
  payments: new Payments({
    db,
    metrics: apiMetrics,
    logger,
    secret: config.PAYMENT_HMAC_SECRET,
  }),
});
const server = createServer(app);
const internal = createInternalServer({ metrics, health, logger });

const shutdown = new GracefulShutdown({ logger, health });
shutdown.addServer(server);
shutdown.onCleanup('redis', () => closeRedis(redis));
shutdown.onCleanup('postgres', () => pool.end());
shutdown.onCleanup('internal-server', () => closeServer(internal));
shutdown.listen();

await listen(internal, config.INTERNAL_PORT, config.BIND_HOST);
await listen(server, config.PORT, config.BIND_HOST);
logger.info(
  { event: 'service.started', port: config.PORT, internal_port: config.INTERNAL_PORT },
  'api started',
);
