// Queue gauges (spec section 6.7), computed when Prometheus scrapes instead of by a job, so they stay
// right while jobs pile up, which is when alert QueueBacklog needs them (A-20).
//   flashmart_queue_jobs{queue, state}           getJobCounts() of each queue
//   flashmart_queue_oldest_waiting_seconds{queue} now - (timestamp + delay) of the oldest waiting job,
//                                                 0 when none: counted from when the job became due,
//                                                 so an order-expiry job does not look 15 min late.
// When Redis fails or is slower than 1 s, the gauges are left out of that scrape (no series) and the
// rest of /metrics is still served.
import { QUEUE_NAMES, type QueueName } from '@flashmart/jobs';
import { Gauge, type Logger, type Registry } from '@flashmart/telemetry';
import type { Queue } from 'bullmq';

export const QUEUE_METRICS_TIMEOUT_MS = 1_000;
export const COUNTED_STATES = ['waiting', 'active', 'delayed', 'failed'] as const;

export type QueueReader = Pick<Queue, 'getJobCounts' | 'getJobs'>;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  promise.catch(() => undefined);
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

export function registerQueueMetrics(
  registry: Registry,
  queues: Record<QueueName, QueueReader>,
  logger: Logger,
  options: { timeoutMs?: number; now?: () => number } = {},
): void {
  const timeoutMs = options.timeoutMs ?? QUEUE_METRICS_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const failed = (gauge: string, err: unknown): void => {
    logger.warn({ event: 'queue.metrics_failed', metric: gauge, err }, 'queue.metrics_failed');
  };

  new Gauge({
    name: 'flashmart_queue_jobs',
    help: 'Jobs per queue and state (waiting, active, delayed, failed), read from Redis at scrape time.',
    labelNames: ['queue', 'state'],
    registers: [registry],
    async collect() {
      try {
        const counts = await withTimeout(
          Promise.all(QUEUE_NAMES.map((queue) => queues[queue].getJobCounts(...COUNTED_STATES))),
          timeoutMs,
        );
        this.reset();
        QUEUE_NAMES.forEach((queue, index) => {
          for (const state of COUNTED_STATES) {
            this.set({ queue, state }, counts[index]?.[state] ?? 0);
          }
        });
      } catch (err) {
        this.reset();
        failed('flashmart_queue_jobs', err);
      }
    },
  });

  new Gauge({
    name: 'flashmart_queue_oldest_waiting_seconds',
    help: 'Seconds the oldest waiting job of a queue has been due (timestamp + delay), 0 when none.',
    labelNames: ['queue'],
    registers: [registry],
    async collect() {
      try {
        // asc=true returns the oldest job of the wait list first.
        const oldest = await withTimeout(
          Promise.all(QUEUE_NAMES.map((queue) => queues[queue].getJobs(['waiting'], 0, 0, true))),
          timeoutMs,
        );
        this.reset();
        const at = now();
        QUEUE_NAMES.forEach((queue, index) => {
          const job = oldest[index]?.[0];
          const dueAt = job === undefined ? at : job.timestamp + (job.delay ?? 0);
          this.set({ queue }, Math.max(0, (at - dueAt) / 1000));
        });
      } catch (err) {
        this.reset();
        failed('flashmart_queue_oldest_waiting_seconds', err);
      }
    },
  });
}
