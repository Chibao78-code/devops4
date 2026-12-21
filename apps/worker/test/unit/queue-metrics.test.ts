import { QUEUE_NAMES, type QueueName } from '@flashmart/jobs';
import { createMetrics } from '@flashmart/telemetry';
import type { Job } from 'bullmq';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { registerQueueMetrics, type QueueReader } from '../../src/queue-metrics.ts';
import { memoryLogger, seriesValue } from '../helpers.ts';

const now = 1_800_000_000_000;

function fakeQueues(
  mode: 'ok' | 'fail' | 'hang',
  oldest: Partial<Record<QueueName, { timestamp: number; delay: number }>> = {},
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
    getJobs: (() => {
      if (mode === 'fail') return Promise.reject(new Error('Connection is closed.'));
      if (mode === 'hang') return new Promise(() => undefined);
      const job = oldest[queue];
      return Promise.resolve(job === undefined ? [] : [job as unknown as Job]);
    }) as QueueReader['getJobs'],
  });
  return Object.fromEntries(QUEUE_NAMES.map((queue) => [queue, reader(queue)])) as Record<
    QueueName,
    QueueReader
  >;
}

function setup(mode: 'ok' | 'fail' | 'hang', oldest = {}) {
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

  it('measures the oldest waiting job from when it was due, 0 for an empty queue', async () => {
    const { metrics } = setup('ok', {
      email: { timestamp: now - 60_000, delay: 0 },
      // created 16 minutes ago with a 15 minute delay: due 1 minute ago
      'order-expiry': { timestamp: now - 16 * 60_000, delay: 15 * 60_000 },
    });
    const oldest = (queue: string) =>
      seriesValue(metrics, 'flashmart_queue_oldest_waiting_seconds', { queue });
    assert.equal(await oldest('email'), 60);
    assert.equal(await oldest('order-expiry'), 60);
    assert.equal(await oldest('order-paid'), 0);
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
