import { JOB_OPTIONS, QUEUE_NAMES, type QueueName } from '@flashmart/jobs';
import { createMetrics } from '@flashmart/telemetry';
import type { Job } from 'bullmq';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  readyAt,
  registerQueueMetrics,
  type QueueReader,
  type WaitingJob,
} from '../../src/queue-metrics.ts';
import { memoryLogger, seriesValue } from '../helpers.ts';

const now = 1_800_000_000_000;
const MINUTE = 60_000;

/**
 * A job of the wait list as BullMQ stores it: `delay` is 0 once a delayed job was promoted, while
 * `opts` keeps the delay and backoff it was added with.
 */
function waitingJob(fields: {
  createdAgoMs: number;
  queue?: QueueName;
  delayMs?: number;
  attemptsStarted?: number;
  attemptsMade?: number;
  processedAgoMs?: number;
}): WaitingJob {
  return {
    timestamp: now - fields.createdAgoMs,
    processedOn: fields.processedAgoMs === undefined ? undefined : now - fields.processedAgoMs,
    attemptsStarted: fields.attemptsStarted ?? 0,
    attemptsMade: fields.attemptsMade ?? 0,
    opts: {
      ...JOB_OPTIONS[fields.queue ?? 'email'],
      ...(fields.delayMs === undefined ? {} : { delay: fields.delayMs }),
    },
  };
}

function fakeQueues(
  mode: 'ok' | 'fail' | 'hang',
  oldest: Partial<Record<QueueName, WaitingJob>> = {},
): Record<QueueName, QueueReader> {
  const reader = (queue: QueueName): QueueReader => ({
    getJobCounts: () => {
      if (mode === 'fail') return Promise.reject(new Error('Connection is closed.'));
      if (mode === 'hang') return new Promise(() => undefined);
      return Promise.resolve({
        waiting: 3,
        active: 1,
        delayed: queue === 'order-expiry' ? 7 : 0,
        failed: 2,
      });
    },
    getJobs: ((types: string[]) => {
      if (mode === 'fail') return Promise.reject(new Error('Connection is closed.'));
      if (mode === 'hang') return new Promise(() => undefined);
      assert.deepEqual(types, ['waiting'], 'only the wait list is read');
      const job = oldest[queue];
      return Promise.resolve(job === undefined ? [] : [job as unknown as Job]);
    }) as QueueReader['getJobs'],
  });
  return Object.fromEntries(QUEUE_NAMES.map((queue) => [queue, reader(queue)])) as Record<
    QueueName,
    QueueReader
  >;
}

function setup(mode: 'ok' | 'fail' | 'hang', oldest: Partial<Record<QueueName, WaitingJob>> = {}) {
  const metrics = createMetrics({ version: 'test', commit: 'test', defaultMetrics: false });
  const log = memoryLogger();
  registerQueueMetrics(metrics.registry, fakeQueues(mode, oldest), log.logger, {
    timeoutMs: 50,
    now: () => now,
  });
  return { metrics, log };
}

describe('queue gauges at scrape time (spec section 6.7, A-20)', () => {
  it('reports job counts per queue and state', async () => {
    const { metrics } = setup('ok');
    const jobs = (queue: string, state: string) =>
      seriesValue(metrics, 'flashmart_queue_jobs', { queue, state });
    assert.equal(await jobs('order-expiry', 'delayed'), 7);
    assert.equal(await jobs('email', 'waiting'), 3);
    assert.equal(await jobs('email', 'active'), 1);
    assert.equal(await jobs('cdn-invalidation', 'failed'), 2);
    assert.equal(await jobs('email', 'completed'), undefined, 'only the four states of the spec');
  });

  it('leaves both gauges out when Redis fails or hangs, and /metrics still renders', async () => {
    for (const mode of ['fail', 'hang'] as const) {
      const { metrics, log } = setup(mode);
      const text = await metrics.registry.metrics();
      assert.match(text, /flashmart_build_info/);
      assert.doesNotMatch(text, /^flashmart_queue_jobs\{/m);
      assert.doesNotMatch(text, /^flashmart_queue_oldest_waiting_seconds\{/m);
      assert.equal(log.events('queue.metrics_failed').length, 2, mode);
    }
  });
});

describe('oldest waiting job: time since it became ready (TL decision D32)', () => {
  it('counts a new job from its creation and a promoted delayed job from when it was due', () => {
    assert.equal(readyAt(waitingJob({ createdAgoMs: MINUTE })), now - MINUTE);
    // An order-expiry job created 16 minutes ago with its 15-minute delay: due 1 minute ago.
    const expiry = waitingJob({
      queue: 'order-expiry',
      createdAgoMs: 16 * MINUTE,
      delayMs: 15 * MINUTE,
    });
    assert.equal(readyAt(expiry), now - MINUTE);
  });

  it('counts a retry from the end of its backoff, not from its creation', () => {
    // cdn-invalidation created 10 minutes ago, 4th attempt started 90 s ago and failed: the 4th
    // backoff of 10 s x 2^3 = 80 s ended 10 s ago.
    const retried = waitingJob({
      queue: 'cdn-invalidation',
      createdAgoMs: 10 * MINUTE,
      attemptsStarted: 4,
      attemptsMade: 4,
      processedAgoMs: 90_000,
    });
    assert.equal(readyAt(retried), now - 10_000);
    // A fixed backoff, as numbers or objects.
    const fixed = { ...retried, opts: { backoff: 20_000 } } as WaitingJob;
    assert.equal(readyAt(fixed), now - 70_000);
  });

  it('counts a stalled job, moved back to wait, from the start of the attempt that stalled', () => {
    const stalled = waitingJob({
      queue: 'order-paid',
      createdAgoMs: 5 * MINUTE,
      attemptsStarted: 2,
      attemptsMade: 1,
      processedAgoMs: 45_000,
    });
    assert.equal(readyAt(stalled), now - 45_000);
  });

  it('sets the gauge per queue, 0 for an empty queue, and never negative', async () => {
    const { metrics } = setup('ok', {
      email: waitingJob({ createdAgoMs: MINUTE }),
      'order-expiry': waitingJob({
        queue: 'order-expiry',
        createdAgoMs: 16 * MINUTE,
        delayMs: 15 * MINUTE,
      }),
      'cdn-invalidation': waitingJob({
        queue: 'cdn-invalidation',
        createdAgoMs: 10 * MINUTE,
        attemptsStarted: 4,
        attemptsMade: 4,
        processedAgoMs: 90_000,
      }),
      // Promoted a little early (Queue.promoteJobs): its backoff has not ended yet.
      'order-paid': waitingJob({
        queue: 'order-paid',
        createdAgoMs: MINUTE,
        attemptsStarted: 1,
        attemptsMade: 1,
        processedAgoMs: 1_000,
      }),
    });
    const oldest = (queue: string) =>
      seriesValue(metrics, 'flashmart_queue_oldest_waiting_seconds', { queue });
    assert.equal(await oldest('email'), 60);
    assert.equal(await oldest('order-expiry'), 60, 'not 16 minutes');
    assert.equal(await oldest('cdn-invalidation'), 10, 'not 10 minutes: QueueBacklog stays quiet');
    assert.equal(await oldest('order-paid'), 0);
    assert.equal(await oldest('business-metrics'), 0);
  });
});
