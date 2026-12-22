// QA suite for the queue gauges of S1-07: docs/qa/test-cases-sprint-1.md TC-S1-07-08, spec section 6.7,
// TL decision D32 ("flashmart_queue_oldest_waiting_seconds must measure only jobs in the wait state,
// time since they became ready, not delayed or retried jobs, so QueueBacklog cannot fire on a retry
// backoff"). Real BullMQ on Redis database 15 with a worker of concurrency 1: when several jobs become
// due together, the worker promotes all of them to `wait` and takes one; the others wait, as they do
// when a burst of orders expires in the same second or e-mails come back from their retry backoff.
// BullMQ 6 sets the job's `delay` field back to 0 when it promotes a delayed job
// (node_modules/bullmq/dist/esm/commands/includes/promoteDelayedJobs.lua), so `timestamp + delay` is
// the creation time of a waiting job, not the time it became due: BUG-002. On 3771c23 both cases
// failed (the gauge read 5.0 s and 4.0 s, 3 runs out of 3); the fix 2f31c7d makes them pass, so they
// are plain tests again (no todo) and guard against the regression.
import { confirmationEmailJob, orderExpiryJob, QUEUE_NAMES, type QueueName } from '@flashmart/jobs';
import { Queue, Worker, type Job, type JobType } from 'bullmq';
import { Redis } from 'ioredis';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { registerQueueMetrics } from '../../src/queue-metrics.ts';
import { memoryLogger, seriesValue, testMetrics } from '../helpers.ts';
import { clearTestRedis, TEST_REDIS_URL, waitFor } from './harness.ts';

let redis: Redis;
let queues: Record<QueueName, Queue>;
let worker: Worker | undefined;
/** Releases the jobs a test worker holds, by job id. */
const gates = new Map<string, () => void>();

before(() => {
  // BullMQ workers need maxRetriesPerRequest: null on their connection.
  redis = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: null });
});
beforeEach(async () => {
  await clearTestRedis(redis);
  queues = Object.fromEntries(
    QUEUE_NAMES.map((name) => [name, new Queue(name, { connection: redis })]),
  ) as Record<QueueName, Queue>;
});
afterEach(async () => {
  for (const open of gates.values()) open();
  gates.clear();
  await worker?.close();
  worker = undefined;
  await Promise.all(Object.values(queues).map((queue) => queue.close()));
  await clearTestRedis(redis);
});
after(async () => {
  await redis.quit();
});

/** Holds every job it takes until its gate is opened; `fails` decides which attempts throw. */
function holdingWorker(queue: QueueName, fails: (job: Job) => boolean = () => false): Worker {
  return new Worker(
    queue,
    async (job) => {
      if (fails(job)) throw new Error('this attempt fails');
      await new Promise<void>((resolve) => gates.set(String(job.id), resolve));
    },
    { connection: redis, concurrency: 1 },
  );
}

/** The gauge as the worker's /metrics computes it at scrape time. */
async function oldestWaiting(queue: QueueName): Promise<number> {
  const { metrics } = testMetrics();
  registerQueueMetrics(metrics.registry, queues, memoryLogger('silent').logger);
  return (
    (await seriesValue(metrics, 'flashmart_queue_oldest_waiting_seconds', { queue })) ?? Number.NaN
  );
}

function waitForCounts(
  queue: QueueName,
  expected: Partial<Record<JobType, number>>,
  timeoutMs: number,
) {
  return waitFor(
    `${queue} counts ${JSON.stringify(expected)}`,
    async () => {
      const counts = await queues[queue].getJobCounts(...(Object.keys(expected) as JobType[]));
      return Object.entries(expected).every(([state, n]) => counts[state] === n)
        ? counts
        : undefined;
    },
    timeoutMs,
  );
}

const sleepUntil = (at: number) =>
  new Promise((resolve) => setTimeout(resolve, Math.max(0, at - Date.now())));

describe('flashmart_queue_oldest_waiting_seconds once a job is due (TC-S1-07-08, D32)', () => {
  it('reports an order-expiry job that became due 1 s ago as about 1 s old', async () => {
    const delayMs = 4_000;
    const createdAt = Date.now();
    const dueAt = createdAt + delayMs;
    for (let i = 0; i < 2; i += 1) {
      const job = orderExpiryJob({ id: randomUUID(), expiresAt: new Date(dueAt) }, createdAt);
      // The same creation time and delay, so both jobs are due at the same millisecond.
      await queues['order-expiry'].add(job.name, job.data, { ...job.opts, timestamp: createdAt });
    }
    worker = holdingWorker('order-expiry');
    // Both jobs become due together: the worker takes one, the other one waits.
    await waitForCounts('order-expiry', { active: 1, waiting: 1 }, delayMs + 10_000);
    await sleepUntil(dueAt + 1_000);
    const age = await oldestWaiting('order-expiry');
    assert.ok(
      age < 2.5,
      `the waiting job is reported ${age} s old; it became due 1 s ago and was created ${(Date.now() - createdAt) / 1000} s ago`,
    );
    // Not just 0: the waiting job is really counted, from when it became due.
    assert.ok(age >= 0.5, `the waiting job is reported ${age} s old; it became due 1 s ago`);
  });

  it('reports an e-mail job back from its retry backoff from when the retry became due', async () => {
    const backoffMs = 3_000;
    const failedAt = new Map<string, number>();
    // Attempt 1 of every e-mail fails; the blocker and attempt 2 are held.
    worker = holdingWorker('email', (job) => {
      if (job.name === 'blocker' || job.attemptsMade > 0) return false;
      failedAt.set(String(job.id), Date.now());
      return true;
    });
    for (let i = 0; i < 2; i += 1) {
      const email = confirmationEmailJob({
        orderId: randomUUID(),
        to: 'customer@flashmart.test',
        subject: 's',
        text: 't',
      });
      await queues.email.add(email.name, email.data, {
        ...email.opts,
        // The queue's own backoff starts at 10 s; a shorter fixed one keeps the test fast.
        backoff: { type: 'fixed', delay: backoffMs },
      });
      await waitForCounts('email', { delayed: i + 1 }, 10_000);
    }
    // A long job holds the only slot while both retries become due.
    const blocker = await queues.email.add('blocker', {}, { attempts: 1 });
    await waitForCounts('email', { active: 1, delayed: 2 }, 10_000);
    const retriesDueAt = Math.max(...failedAt.values()) + backoffMs;
    await sleepUntil(retriesDueAt + 500);
    // The slot frees: the worker promotes both due retries and takes one; the other one waits.
    gates.get(String(blocker.id))?.();
    await waitForCounts('email', { active: 1, waiting: 1, delayed: 0 }, 10_000);
    await sleepUntil(retriesDueAt + 1_000);
    const age = await oldestWaiting('email');
    assert.ok(
      age < 2.5,
      `the retried job is reported ${age} s old; its retry became due ${(Date.now() - retriesDueAt) / 1000} s ago`,
    );
    assert.ok(age >= 0.5, `the retried job is reported ${age} s old; it waits since about 1 s`);
  });
});
