// The worker's queues and BullMQ workers, wired to the job handlers (spec section 6).
// start(): business-metrics scheduler, order-expiry reconciliation, then the workers start fetching.
// close(): the workers finish their running jobs, then the queues close (BR-P67).
import {
  BUSINESS_METRICS_EVERY_MS,
  BUSINESS_METRICS_SCHEDULER_ID,
  CONCURRENCY,
  JOB_OPTIONS,
  QUEUE,
  QUEUE_NAMES,
  type QueueName,
} from '@flashmart/jobs';
import type { Logger, Metrics } from '@flashmart/telemetry';
import { isNotConnectionError, Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import type { WorkerConfig } from './config.ts';
import { refreshBusinessMetrics } from './jobs/business-metrics.ts';
import { invalidateProduct, type CloudFrontPort } from './jobs/cdn-invalidation.ts';
import { sendEmail, type Mailer } from './jobs/email.ts';
import { expireOrder, reconcileOrderExpiry } from './jobs/order-expiry.ts';
import { queueConfirmation } from './jobs/order-paid.ts';
import type { WorkerMetrics } from './metrics.ts';
import { registerQueueMetrics } from './queue-metrics.ts';
import { jobProcessor, type JobHandler } from './runner.ts';

export type JobSettings = Pick<
  WorkerConfig,
  | 'EMAIL_TO'
  | 'EMAIL_FROM'
  | 'WEB_REVALIDATE_URL'
  | 'REVALIDATE_TOKEN'
  | 'CDN_INVALIDATION_MODE'
  | 'CLOUDFRONT_DISTRIBUTION_ID'
>;

export interface WorkerAppOptions {
  settings: JobSettings;
  logger: Logger;
  /** Shared telemetry metrics (registry, outgoing HTTP calls). */
  metrics: Metrics;
  workerMetrics: WorkerMetrics;
  pool: Pool;
  /** For BullMQ Workers: maxRetriesPerRequest null (redis.ts). */
  workerRedis: Redis;
  /** For Queues and queue metrics: fails fast (redis.ts). */
  queueRedis: Redis;
  mailer: Mailer;
  /** Only with CDN_INVALIDATION_MODE=cloudfront. */
  cloudfront?: CloudFrontPort;
  /** Queues this process consumes. Default: all five. Tests start a subset. */
  consume?: readonly QueueName[];
}

export interface WorkerApp {
  queues: Record<QueueName, Queue>;
  workers: Map<QueueName, Worker>;
  start(): Promise<void>;
  close(): Promise<void>;
}

export function createWorkerApp(options: WorkerAppOptions): WorkerApp {
  const { settings, logger, metrics, workerMetrics, pool } = options;
  const runner = { logger, metrics: workerMetrics };

  const queues = Object.fromEntries(
    QUEUE_NAMES.map((name) => {
      const queue = new Queue(name, { connection: options.queueRedis });
      // Connection errors are logged once by the client's own listener (redis.ts).
      queue.on('error', (err) =>
        logger[isNotConnectionError(err) ? 'warn' : 'debug'](
          { event: 'queue.error', queue: name, err },
          'queue.error',
        ),
      );
      return [name, queue];
    }),
  ) as Record<QueueName, Queue>;
  registerQueueMetrics(metrics.registry, queues, logger);

  const handlers: { [Q in QueueName]: JobHandler<Q> } = {
    'order-expiry': (payload) =>
      expireOrder({ pool, metrics: workerMetrics, logger }, payload.order_id),
    'order-paid': (payload) =>
      queueConfirmation(
        {
          pool,
          metrics: workerMetrics,
          emailQueue: queues[QUEUE.email],
          emailTo: settings.EMAIL_TO,
        },
        payload,
      ),
    email: (payload, _job, attempt) =>
      sendEmail({ mailer: options.mailer, logger, from: settings.EMAIL_FROM }, payload, attempt),
    'cdn-invalidation': (payload, job, attempt) =>
      invalidateProduct(
        {
          metrics,
          logger,
          revalidateUrl: settings.WEB_REVALIDATE_URL,
          revalidateToken: settings.REVALIDATE_TOKEN,
          mode: settings.CDN_INVALIDATION_MODE,
          distributionId: settings.CLOUDFRONT_DISTRIBUTION_ID,
          cloudfront: options.cloudfront,
        },
        payload,
        job,
        attempt,
      ),
    'business-metrics': () => refreshBusinessMetrics({ pool, metrics: workerMetrics }),
  };

  const consumed = options.consume ?? QUEUE_NAMES;
  const workers = new Map<QueueName, Worker>();
  for (const name of consumed) {
    const worker = new Worker(
      name,
      jobProcessor(name, handlers[name] as JobHandler<QueueName>, runner),
      {
        connection: options.workerRedis,
        concurrency: CONCURRENCY[name],
        autorun: false,
      },
    );
    worker.on('error', (err) =>
      logger[isNotConnectionError(err) ? 'error' : 'debug'](
        { event: 'worker.error', queue: name, err },
        'worker.error',
      ),
    );
    // A job whose lock expired, usually because the process stopped: BullMQ runs it again.
    worker.on('stalled', (jobId) =>
      logger.warn({ event: 'job.stalled', queue: name, job_id: jobId }, 'job.stalled'),
    );
    workers.set(name, worker);
  }

  return {
    queues,
    workers,
    async start() {
      if (workers.has(QUEUE.businessMetrics)) {
        // Upserting again on every start never adds a second schedule (BR-P88).
        await queues[QUEUE.businessMetrics].upsertJobScheduler(
          BUSINESS_METRICS_SCHEDULER_ID,
          { every: BUSINESS_METRICS_EVERY_MS },
          { name: QUEUE.businessMetrics, data: {}, opts: JOB_OPTIONS[QUEUE.businessMetrics] },
        );
      }
      if (workers.has(QUEUE.orderExpiry)) {
        await reconcileOrderExpiry({
          pool,
          metrics: workerMetrics,
          logger,
          queue: queues[QUEUE.orderExpiry],
        });
      }
      for (const [name, worker] of workers) {
        worker
          .run()
          .catch((err: unknown) =>
            logger.error({ event: 'worker.stopped', queue: name, err }, 'worker.stopped'),
          );
      }
    },
    async close() {
      // Each worker stops fetching and waits for its running jobs (architecture.md section 7.6).
      await Promise.all([...workers.values()].map((worker) => worker.close()));
      await Promise.all(Object.values(queues).map((queue) => queue.close()));
    },
  };
}
