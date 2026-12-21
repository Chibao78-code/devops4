import { Backoffs, type BackoffOptions } from 'bullmq';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CONCURRENCY, JOB_OPTIONS, QUEUE_NAMES, RETENTION, type QueueName } from '../src/index.ts';

/** Wait before a retry, computed by BullMQ's own backoff code. */
function retryWaitMs(queue: QueueName, attemptsMade: number): number {
  const { backoff } = JOB_OPTIONS[queue] as { backoff?: BackoffOptions };
  const normalized = backoff === undefined ? undefined : Backoffs.normalize(backoff);
  if (normalized === undefined) return 0;
  return Number(Backoffs.calculate(normalized, attemptsMade, new Error('test'), {} as never));
}

/** Total wait over every retry of a job that keeps failing. */
function totalRetryWaitSeconds(queue: QueueName): number {
  let total = 0;
  for (let attemptsMade = 1; attemptsMade < JOB_OPTIONS[queue].attempts; attemptsMade += 1) {
    total += retryWaitMs(queue, attemptsMade);
  }
  return total / 1000;
}

describe('queues (BR-P60)', () => {
  it('has the five queues of section 6.1, valid as BullMQ queue names', () => {
    assert.deepEqual(QUEUE_NAMES, [
      'order-expiry',
      'order-paid',
      'email',
      'cdn-invalidation',
      'business-metrics',
    ]);
    for (const name of QUEUE_NAMES) assert.ok(!name.includes(':'), name);
  });
});

describe('job options (section 6.1, BR-P63, D8)', () => {
  it('uses the attempts and concurrency of the spec table', () => {
    const table = QUEUE_NAMES.map((queue) => [
      queue,
      JOB_OPTIONS[queue].attempts,
      CONCURRENCY[queue],
    ]);
    assert.deepEqual(table, [
      ['order-expiry', 10, 5],
      ['order-paid', 5, 5],
      ['email', 8, 5],
      ['cdn-invalidation', 5, 1],
      ['business-metrics', 1, 1],
    ]);
  });

  it('waits delay x 2^(k-1) before retry k, the totals of the spec', () => {
    // order-expiry: 5 s -> 1280 s, about 43 min; order-paid 5 s -> 40 s, about 75 s;
    // email 10 s -> 640 s, about 21 min; cdn-invalidation 10 s -> 80 s, about 2.5 min.
    assert.equal(totalRetryWaitSeconds('order-expiry'), 2555);
    assert.equal(totalRetryWaitSeconds('order-paid'), 75);
    assert.equal(totalRetryWaitSeconds('email'), 1270);
    assert.equal(totalRetryWaitSeconds('cdn-invalidation'), 150);
    assert.equal(totalRetryWaitSeconds('business-metrics'), 0);
    assert.equal(retryWaitMs('order-expiry', 1), 5_000, 'the first retry waits 5 s');
    assert.equal(retryWaitMs('order-expiry', 9), 1_280_000, 'the last retry waits 1280 s');
  });

  it('keeps completed jobs 1 hour (1000 at most) and failed jobs 7 days on every queue', () => {
    assert.deepEqual(RETENTION, {
      removeOnComplete: { age: 3600, count: 1000 },
      removeOnFail: { age: 604800 },
    });
    for (const queue of QUEUE_NAMES) {
      assert.deepEqual(JOB_OPTIONS[queue].removeOnComplete, RETENTION.removeOnComplete, queue);
      assert.deepEqual(JOB_OPTIONS[queue].removeOnFail, RETENTION.removeOnFail, queue);
    }
  });
});
