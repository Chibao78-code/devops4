// worker entry point: wires configuration, PostgreSQL, Redis, telemetry, the internal server and the
// BullMQ workers.
//   npm run dev -w @flashmart/worker     (reads ../../.env, restarts on change)
// Shutdown (architecture.md section 7.6): SIGTERM -> /readyz answers 503 -> the BullMQ workers stop
// fetching and finish their running jobs -> Redis, PostgreSQL, SMTP and the internal server close.
import { CloudFrontClient } from '@aws-sdk/client-cloudfront';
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
import { createWorkerApp } from './app.ts';
import { workerEnv } from './config.ts';
import { createPool } from './db.ts';
import { createMailer } from './jobs/email.ts';
import { createWorkerMetrics } from './metrics.ts';
import { closeRedis, createQueueRedis, createWorkerRedis, redisReady } from './redis.ts';

const config = loadConfigOrExit(workerEnv, 'worker');
const logger = createLogger({
  service: 'worker',
  env: config.APP_ENV,
  version: config.VERSION,
  level: config.LOG_LEVEL,
});
exitOnFatalErrors(logger);

const metrics = createMetrics({ version: config.VERSION, commit: config.GIT_SHA });
const pool = createPool(config, logger);
const workerMetrics = createWorkerMetrics(metrics.registry, pool);
const workerRedis = createWorkerRedis(config.REDIS_URL, logger);
const queueRedis = createQueueRedis(config.REDIS_URL, logger);
const mailer = createMailer(config);

const health = new Health({
  postgres: () => pool.query('SELECT 1'),
  redis: () => queueRedis.ping(),
});

const app = createWorkerApp({
  settings: config,
  logger,
  metrics,
  workerMetrics,
  pool,
  workerRedis,
  queueRedis,
  mailer,
  // CloudFront is a global service signed in us-east-1. Credentials come from the instance role
  // (IMDSv2, no access key). BullMQ retries the job, so the SDK does not retry on its own.
  cloudfront:
    config.CDN_INVALIDATION_MODE === 'cloudfront'
      ? new CloudFrontClient({ region: 'us-east-1', maxAttempts: 1 })
      : undefined,
});
const internal = createInternalServer({ metrics, health, logger });

const shutdown = new GracefulShutdown({ logger, health });
shutdown.onCleanup('bullmq', () => app.close());
shutdown.onCleanup('redis', () => Promise.all([closeRedis(workerRedis), closeRedis(queueRedis)]));
shutdown.onCleanup('postgres', () => pool.end());
shutdown.onCleanup('smtp', () => mailer.close());
shutdown.onCleanup('internal-server', () => closeServer(internal));
shutdown.listen();

await listen(internal, config.INTERNAL_PORT, config.BIND_HOST);
try {
  await redisReady(queueRedis);
  await app.start();
} catch (err) {
  // Without the scheduler and the reconciliation the worker would run half-started: stop, and let
  // the container restart it.
  logger.fatal({ event: 'worker.start_failed', err }, 'worker.start_failed');
  process.exit(1);
}
logger.info(
  {
    event: 'service.started',
    internal_port: config.INTERNAL_PORT,
    cdn_invalidation_mode: config.CDN_INVALIDATION_MODE,
  },
  'worker started',
);
