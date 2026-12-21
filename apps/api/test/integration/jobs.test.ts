// Jobs the api adds for the worker (S1-07, TL decision D12): order-expiry after checkout commits,
// order-paid after a callback made the order paid. Read back from BullMQ on Redis database 15.
import { Queue } from 'bullmq';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { ProductView } from '../../src/catalog.ts';
import type { PlacedOrder } from '../../src/orders.ts';
import {
  clearTestRedis,
  memoryLogger,
  prepareDatabase,
  seriesValue,
  startApi,
  type MemoryLogger,
  type TestApi,
} from './api.ts';
import { startFakePayments, type FakePayments } from './fake-payments.ts';
import { TEST_HMAC_SECRET } from './harness.ts';

let api: TestApi;
let gateway: FakePayments;
let log: MemoryLogger;
let product: ProductView;
let expiryQueue: Queue;
let paidQueue: Queue;

before(async () => {
  await prepareDatabase();
  gateway = await startFakePayments();
  log = memoryLogger();
  api = await startApi({ paymentBaseUrl: gateway.url, logger: log.logger });
  expiryQueue = new Queue('order-expiry', { connection: api.redis });
  paidQueue = new Queue('order-paid', { connection: api.redis });
  const { products } = (await (await fetch(`${api.url}/api/public/products`)).json()) as {
    products: ProductView[];
  };
  product = products.find((p) => p.sku === 'FM-0020') as ProductView;
});
beforeEach(() => clearTestRedis(api.redis));
after(async () => {
  await expiryQueue.close();
  await paidQueue.close();
  await api.close();
  await gateway.close();
});

async function placeOrder(shop: TestApi, requestId: string): Promise<PlacedOrder> {
  const res = await fetch(`${shop.url}/api/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-request-id': requestId },
    body: JSON.stringify({
      customer_ref: randomUUID(),
      items: [{ product_id: product.id, quantity: 1 }],
    }),
  });
  assert.equal(res.status, 201);
  return (await res.json()) as PlacedOrder;
}

/** A callback signed the way payment-mock signs it (BR-P21, TL decision D1). */
async function sendCallback(
  order: PlacedOrder,
  status: 'succeeded' | 'failed',
  requestId: string,
  body = JSON.stringify({
    provider_txn_id: `txn_${randomBytes(16).toString('hex')}`,
    session_id: randomUUID(),
    order_id: order.order_id,
    status,
    amount_vnd: order.total_vnd,
    completed_at: new Date().toISOString(),
  }),
): Promise<{ result: string; body: string }> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', TEST_HMAC_SECRET)
    .update(`${timestamp}.${body}`)
    .digest('hex');
  const res = await fetch(`${api.url}/api/payments/callback`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-request-id': requestId,
      'x-timestamp': timestamp,
      'x-signature': `sha256=${signature}`,
    },
    body,
  });
  assert.equal(res.status, 200);
  return { result: ((await res.json()) as { result: string }).result, body };
}

describe('order-expiry after checkout (BR-P70, D12)', () => {
  it('adds a job with the order id, delayed until expires_at, with the request id', async () => {
    const placed = await placeOrder(api, 'order-req-42');
    const job = await expiryQueue.getJob(placed.order_id);
    assert.ok(job, 'job exists');
    assert.equal(job.name, 'order-expiry');
    assert.deepEqual(job.data, { order_id: placed.order_id, request_id: 'order-req-42' });
    assert.equal(await job.getState(), 'delayed');
    assert.equal(job.opts.attempts, 10);
    const dueAt = job.timestamp + job.delay;
    assert.ok(
      Math.abs(dueAt - Date.parse(placed.expires_at)) < 1_000,
      `due ${new Date(dueAt).toISOString()}, expires ${placed.expires_at}`,
    );
    assert.equal(
      await seriesValue(api.metrics, 'flashmart_queue_enqueue_failures_total', {
        queue: 'order-expiry',
      }),
      0,
    );
  });

  it('still places the order when Redis is down, and logs and counts the failed enqueue', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const downLog = memoryLogger();
    const shop = await startApi({
      paymentBaseUrl: gateway.url,
      redisUrl: `redis://127.0.0.1:${port}/15`,
      logger: downLog.logger,
    });
    try {
      const placed = await placeOrder(shop, 'order-req-43');
      assert.equal(placed.status, 'pending_payment');
      assert.equal(
        await seriesValue(shop.metrics, 'flashmart_queue_enqueue_failures_total', {
          queue: 'order-expiry',
        }),
        1,
      );
      const [failed] = downLog.events('job.enqueue_failed');
      assert.equal(failed?.['level'], 'error');
      assert.equal(failed?.['queue'], 'order-expiry');
      assert.equal(failed?.['order_id'], placed.order_id);
      assert.equal(failed?.['request_id'], 'order-req-43');
    } finally {
      await shop.close();
    }
  });
});

describe('order-paid after a paid callback (BR-P38, D12)', () => {
  it('adds one job per paid order with the request id of the callback', async () => {
    const placed = await placeOrder(api, 'order-req-44');
    const first = await sendCallback(placed, 'succeeded', 'pay-req-44');
    assert.equal(first.result, 'processed');
    const job = await paidQueue.getJob(placed.order_id);
    assert.ok(job, 'job exists');
    assert.equal(job.name, 'order-paid');
    assert.deepEqual(job.data, { order_id: placed.order_id, request_id: 'pay-req-44' });
    assert.equal(job.opts.attempts, 5);

    // A second delivery of the same transaction is a duplicate: no second job.
    const again = await sendCallback(placed, 'succeeded', 'pay-req-45', first.body);
    assert.equal(again.result, 'duplicate');
    assert.deepEqual(await paidQueue.getJobCounts('waiting', 'delayed'), {
      waiting: 1,
      delayed: 0,
    });
    assert.equal(
      log.events('job.enqueue_failed').filter((line) => line['order_id'] === placed.order_id)
        .length,
      0,
    );
  });

  it('adds no job when the payment failed', async () => {
    const placed = await placeOrder(api, 'order-req-46');
    assert.equal((await sendCallback(placed, 'failed', 'pay-req-46')).result, 'processed');
    assert.equal(await paidQueue.getJob(placed.order_id), undefined);
  });
});
