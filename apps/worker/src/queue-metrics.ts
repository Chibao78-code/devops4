// Queue gauges (spec section 6.7), computed when Prometheus scrapes instead of by a job, so they stay
// right while jobs pile up, which is when alert QueueBacklog needs them (A-20).
//   flashmart_queue_jobs{queue, state}           getJobCounts() of each queue
//   flashmart_queue_oldest_waiting_seconds{queue} how long the oldest job in the wait list has been
//                                                 ready to run, 0 when none (TL decision D32): delayed
//                                                 jobs and jobs in a retry backoff are not waiting,
//                                                 and their delay or backoff never counts as waiting.
// When Redis fails or is slower than 1 s, the gauges are left out of that scrape (no series) and the
// rest of /metrics is still served.
import { QUEUE_NAMES, type QueueName } from '@flashmart/jobs';
import { Gauge, type Logger, type Registry } from '@flashmart/telemetry';
import type { Job, JobsOptions, Queue } from 'bullmq';

export const QUEUE_METRICS_TIMEOUT_MS = 1_000;
export const COUNTED_STATES = ['waiting', 'active', 'delayed', 'failed'] as const;

export type QueueReader = Pick<Queue, 'getJobCounts' | 'getJobs'>;

/** The fields of a waiting BullMQ job that tell when it became ready. */
export type WaitingJob = Pick<
  Job,
  'timestamp' | 'processedOn' | 'attemptsMade' | 'attemptsStarted' | 'opts'
>;

/** The backoff BullMQ waited after failure number `attemptsMade` (built-in strategies, no jitter). */
function backoffMs(backoff: JobsOptions['backoff'], attemptsMade: number): number {
  if (backoff === undefined) return 0;
  if (typeof backoff === 'number') return backoff;
  const delay = backoff.delay ?? 0;
  if (backoff.type === 'exponential') return Math.round(2 ** (attemptsMade - 1) * delay);
  return backoff.type === 'fixed' ? delay : 0;
}

/**
 * When a job of the wait list became ready to run (D32). BullMQ keeps the creation `timestamp` and
 * resets the job's `delay` to 0 when it promotes a delayed job, so `timestamp + delay` would count the
 * delay of an order-expiry job (15 minutes) or the backoff of a retry as waiting time.
 * - Never started: ready `opts.delay` after its creation (at once for most jobs).
 * - Started more often than finished: its worker stopped and BullMQ moved it back (stalled), after
 *   `processedOn`, the start of that attempt.
 * - Otherwise a retry: its last attempt started at `processedOn`, failed, and the job became ready one
 *   backoff later.
 * The last two are lower bounds (the attempt's own duration is unknown), so the gauge can read high
 * by the length of one attempt, or by up to about a minute for a stalled job (lock duration plus the
 * stalled check interval): never by a whole delay or backoff.
 */
export function readyAt(job: WaitingJob): number {
  const started = job.attemptsStarted ?? 0;
  if (started === 0 || job.processedOn === undefined) {
    return job.timestamp + (job.opts.delay ?? 0);
  }
  if (started > job.attemptsMade) return job.processedOn;
  return job.processedOn + backoffMs(job.opts.backoff, job.attemptsMade);
}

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
    help: 'Seconds the oldest job in the wait list of a queue has been ready to run, 0 when none.',
    labelNames: ['queue'],
    registers: [registry],
    async collect() {
      try {
        // Only the wait list ('waiting' is BullMQ's name for it): delayed jobs, retries in their
        // backoff included, are not ready yet. asc=true returns the job that entered it first.
        const oldest = await withTimeout(
          Promise.all(QUEUE_NAMES.map((queue) => queues[queue].getJobs(['waiting'], 0, 0, true))),
          timeoutMs,
        );
        this.reset();
        const at = now();
        QUEUE_NAMES.forEach((queue, index) => {
          const job = oldest[index]?.[0];
          const ready = job === undefined ? at : readyAt(job);
          this.set({ queue }, Math.max(0, (at - ready) / 1000));
        });
      } catch (err) {
        this.reset();
        failed('flashmart_queue_oldest_waiting_seconds', err);
      }
    },
  });
}
