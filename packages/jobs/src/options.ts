// Attempts, backoff, retention and concurrency of every queue (docs/specs/payments-and-jobs.md
// section 6.1, BR-P63; TL decision D8 keeps these numbers for version 1). Producers pass the options
// with each job, so a job keeps the rules it was created with.
import type { JobsOptions } from 'bullmq';
import type { QueueName } from './queues.ts';

/**
 * Completed jobs are kept 1 hour (at most 1000 per queue), failed jobs 7 days, long enough to look at
 * them and `retry()` them. While a job is kept, adding another job with its id does nothing (BR-P62).
 */
export const RETENTION = {
  removeOnComplete: { age: 3_600, count: 1_000 },
  removeOnFail: { age: 604_800 },
} as const satisfies JobsOptions;

/** Retry k (1-based) waits `delay × 2^(k−1)`: BullMQ's built-in exponential backoff, no jitter. */
export const JOB_OPTIONS = {
  /** 9 retries, 5 s up to 1280 s: about 43 minutes before the order stays stuck. */
  'order-expiry': { attempts: 10, backoff: { type: 'exponential', delay: 5_000 }, ...RETENTION },
  /** 4 retries, 5 s up to 40 s: about 75 seconds. */
  'order-paid': { attempts: 5, backoff: { type: 'exponential', delay: 5_000 }, ...RETENTION },
  /** 7 retries, 10 s up to 640 s: about 21 minutes. */
  email: { attempts: 8, backoff: { type: 'exponential', delay: 10_000 }, ...RETENTION },
  /** 4 retries, 10 s up to 80 s: about 2.5 minutes. */
  'cdn-invalidation': {
    attempts: 5,
    backoff: { type: 'exponential', delay: 10_000 },
    ...RETENTION,
  },
  /** No retry: the next run 30 seconds later replaces a failed one. */
  'business-metrics': { attempts: 1, ...RETENTION },
} as const satisfies Record<QueueName, JobsOptions>;

/** Jobs one worker process runs at the same time, per queue. */
export const CONCURRENCY = {
  'order-expiry': 5,
  'order-paid': 5,
  email: 5,
  'cdn-invalidation': 1,
  'business-metrics': 1,
} as const satisfies Record<QueueName, number>;

/** `upsertJobScheduler` id and interval of the business metrics job (BR-P88). */
export const BUSINESS_METRICS_SCHEDULER_ID = 'business-metrics';
export const BUSINESS_METRICS_EVERY_MS = 30_000;
