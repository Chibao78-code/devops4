import {
  createLogger,
  createMetrics,
  runWithRequestContext,
  type Metrics,
} from '@flashmart/telemetry';
import type { JobsOptions } from 'bullmq';
import type { Redis } from 'ioredis';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { JobProducer, type QueueClient, type QueueName } from '../src/index.ts';

const orderId = 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c';
const productId = '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77';

interface Added {
  queue: QueueName;
  name: string;
  data: Record<string, unknown>;
  opts: JobsOptions | undefined;
}

/** Fake queues: `add` behaves as `mode` says, every call is recorded. */
function setup(mode: 'ok' | 'fail' | 'hang' = 'ok') {
  const added: Added[] = [];
  const closed: QueueName[] = [];
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({
    service: 'api',
    env: 'local',
    version: 'test',
    destination: {
      write: (line: string) => lines.push(JSON.parse(line) as Record<string, unknown>),
    },
  });
  const metrics: Metrics = createMetrics({
    version: 'test',
    commit: 'test',
    defaultMetrics: false,
  });
  const createQueue = (queue: QueueName): QueueClient => ({
    add(name, data, opts) {
      added.push({ queue, name, data: data as Record<string, unknown>, opts });
      if (mode === 'fail') return Promise.reject(new Error('Connection is closed.'));
      if (mode === 'hang') return new Promise(() => undefined);
      return Promise.resolve({ id: opts?.jobId });
    },
    close() {
      closed.push(queue);
      return Promise.resolve();
    },
  });
  const producer = new JobProducer({
    connection: {} as Redis,
    logger,
    registry: metrics.registry,
    timeoutMs: 50,
    createQueue,
  });
  const failures = async (queue: string) => {
    const { values } = await metrics.registry
      .getSingleMetric('flashmart_queue_enqueue_failures_total')!
      .get();
    return values.find((value) => value.labels['queue'] === queue)?.value;
  };
  return { producer, added, closed, lines, failures };
}

describe('JobProducer (D12)', () => {
  it('adds order-expiry with the order id, the delay and the request id of the current request', async () => {
    const { producer, added } = setup();
    const expiresAt = new Date(Date.now() + 15 * 60_000);
    const ok = await runWithRequestContext({ requestId: 'order-req-1' }, () =>
      producer.enqueueOrderExpiry({ id: orderId, expiresAt }),
    );
    assert.equal(ok, true);
    assert.equal(added.length, 1);
    const [job] = added;
    assert.equal(job?.queue, 'order-expiry');
    assert.equal(job?.name, 'order-expiry');
    assert.deepEqual(job?.data, { order_id: orderId, request_id: 'order-req-1' });
    assert.equal(job?.opts?.jobId, orderId);
    const delay = Number(job?.opts?.delay);
    assert.ok(delay > 14.9 * 60_000 && delay <= 15 * 60_000, `delay ${delay}`);
  });

  it('adds order-paid and cdn-invalidation to their own queues', async () => {
    const { producer, added } = setup();
    assert.equal(await producer.enqueueOrderPaid(orderId), true);
    assert.equal(
      await producer.enqueueCdnInvalidation({
        productId,
        reason: 'product_updated',
        requestedAt: new Date(),
      }),
      true,
    );
    assert.deepEqual(
      added.map((job) => [job.queue, job.opts?.jobId]),
      [
        ['order-paid', orderId],
        ['cdn-invalidation', undefined],
      ],
    );
    assert.equal(added[1]?.data['product_id'], productId);
  });

  it('never throws when Redis fails: logs job.enqueue_failed, counts it and resolves false', async () => {
    const { producer, lines, failures } = setup('fail');
    assert.equal(await failures('order-expiry'), 0, 'series exists before the first failure');
    const ok = await producer.enqueueOrderExpiry({ id: orderId, expiresAt: new Date() });
    assert.equal(ok, false);
    assert.equal(await failures('order-expiry'), 1);
    assert.equal(await failures('order-paid'), 0);
    const line = lines.find((l) => l['event'] === 'job.enqueue_failed');
    assert.equal(line?.['level'], 'error');
    assert.equal(line?.['msg'], 'job.enqueue_failed');
    assert.equal(line?.['queue'], 'order-expiry');
    assert.equal(line?.['order_id'], orderId);
    assert.equal((line?.['err'] as { message?: string }).message, 'Connection is closed.');
  });

  it('gives up after the timeout when Redis does not answer', async () => {
    const { producer, lines, failures } = setup('hang');
    const started = Date.now();
    assert.equal(await producer.enqueueOrderPaid(orderId), false);
    assert.ok(Date.now() - started < 1_000);
    assert.equal(await failures('order-paid'), 1);
    const line = lines.find((l) => l['event'] === 'job.enqueue_failed');
    assert.equal((line?.['err'] as { type?: string }).type, 'EnqueueTimeoutError');
  });

  it('counts a job it cannot build instead of throwing', async () => {
    const { producer, added, failures } = setup();
    assert.equal(await producer.enqueueOrderPaid('not-a-uuid'), false);
    assert.equal(added.length, 0);
    assert.equal(await failures('order-paid'), 1);
  });

  it('closes every queue it opened', async () => {
    const { producer, closed } = setup();
    await producer.close();
    assert.deepEqual(closed.sort(), ['cdn-invalidation', 'order-expiry', 'order-paid']);
  });
});
