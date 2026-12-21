// End to end on the server side (S1-07): the api's producer and payment callback code, BullMQ on
// Redis database 15, the worker, PostgreSQL and Mailpit.
//   - an unpaid order expires through its real delayed job, and its stock comes back exactly once,
//     also when the job runs again or a payment callback races it (AC-S1-07-01 to 03, spec 5.3);
//   - a paid order sends exactly one confirmation e-mail (AC-S1-07-05).
// The api code (Payments, its metrics and database client) is imported from @flashmart/api and
// called directly: the HTTP route and the signature check are tested in the api's own tests.
import { createDatabase, createPool as createApiPool } from '@flashmart/api/src/db/client.ts';
import { createApiMetrics } from '@flashmart/api/src/metrics.ts';
import { callbackSchema, Payments } from '@flashmart/api/src/payments.ts';
import { JobProducer } from '@flashmart/jobs';
import { createMetrics, runWithRequestContext } from '@flashmart/telemetry';
import { Redis } from 'ioredis';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import type { Pool } from 'pg';
import { createPool } from '../../src/db.ts';
import { expireOrder } from '../../src/jobs/order-expiry.ts';
import { memoryLogger, seriesValue } from '../helpers.ts';
import {
  clearTestRedis,
  mailpitHeaders,
  mailpitMessages,
  prepareDatabase,
  startWorker,
  TEST_REDIS_URL,
  testDatabaseConfig,
  waitFor,
  type StartWorkerOptions,
  type TestWorker,
} from './harness.ts';
import { available, orderRow, placeOrder, productBySku } from './orders.ts';

const API_POOL_NAME = 'flashmart-api-race';
const silent = memoryLogger('silent').logger;

let redis: Redis;
let pool: Pool;
let apiPool: Pool;
let producer: JobProducer;
let payments: Payments;
let worker: TestWorker | undefined;

before(async () => {
  await prepareDatabase();
  redis = new Redis(TEST_REDIS_URL);
  pool = createPool(testDatabaseConfig(), silent, 'flashmart-worker-test-check');
  apiPool = createApiPool(testDatabaseConfig(), silent, API_POOL_NAME);
  // The api's side, wired like apps/api/src/main.ts: its producer and its callback handling.
  const apiRegistry = createMetrics({ version: 'test', commit: 'test', defaultMetrics: false });
  producer = new JobProducer({ connection: redis, logger: silent, registry: apiRegistry.registry });
  payments = new Payments({
    db: createDatabase(apiPool),
    metrics: createApiMetrics(apiRegistry.registry, apiPool),
    logger: silent,
    secret: 'not-used-the-signature-is-tested-by-the-api-0123',
    jobs: producer,
  });
});
beforeEach(() => clearTestRedis(redis));
afterEach(async () => {
  await worker?.close();
  worker = undefined;
});
after(async () => {
  await producer.close();
  await redis.quit();
  await pool.end();
  await apiPool.end();
});

/** A verified success callback for `order`, as Payments receives it after the signature check. */
function successCallback(orderId: string, amountVnd: number) {
  return callbackSchema.parse({
    provider_txn_id: `txn_${randomBytes(16).toString('hex')}`,
    session_id: randomUUID(),
    order_id: orderId,
    status: 'succeeded',
    amount_vnd: amountVnd,
    completed_at: new Date().toISOString(),
  });
}

/** Starts the worker for this test; afterEach closes it. */
async function start(consume: StartWorkerOptions['consume']): Promise<TestWorker> {
  const running = await startWorker({ consume });
  worker = running;
  return running;
}

const expiredCount = (running: TestWorker) =>
  seriesValue(running.metrics, 'flashmart_orders_closed_total', { reason: 'expired' });

function completions(running: TestWorker, queue: string, jobId: string) {
  return running.log
    .events('job.completed')
    .filter((line) => line['queue'] === queue && line['job_id'] === jobId);
}

describe('order-expiry through the real delayed job (AC-S1-07-01 to 03)', () => {
  it('expires an unpaid order at expires_at and returns its stock', async () => {
    const running = await start(['order-expiry']);
    const product = await productBySku(pool, 'FM-0004');
    const order = await placeOrder(pool, {
      productId: product.id,
      quantity: 2,
      expiresInMs: 1_500,
      requestId: 'order-req-e2e-1',
    });
    assert.equal(await available(pool, product.id), product.available - 2);
    // What the api does right after the checkout transaction committed (BR-P70).
    const added = await runWithRequestContext({ requestId: 'order-req-e2e-1' }, () =>
      producer.enqueueOrderExpiry({ id: order.id, expiresAt: order.expiresAt }),
    );
    assert.equal(added, true);
    const queue = running.app.queues['order-expiry'];
    assert.equal(await queue.getJobState(order.id), 'delayed');
    assert.equal((await orderRow(pool, order.id)).status, 'pending_payment');

    await waitFor('the order to expire', async () =>
      (await orderRow(pool, order.id)).status === 'expired' ? true : undefined,
    );
    const row = await orderRow(pool, order.id);
    assert.equal(row.close_reason, 'expired');
    assert.ok(row.closed_at, 'closed_at is set');
    const lateness = row.closed_at.getTime() - order.expiresAt.getTime();
    assert.ok(lateness >= 0 && lateness < 5_000, `expired ${lateness} ms after expires_at`);
    assert.equal(await available(pool, product.id), product.available, 'the 2 units came back');
    assert.equal(await expiredCount(running), 1);

    const [expired] = running.log.events('order.expired');
    assert.equal(expired?.['order_id'], order.id);
    assert.equal(expired?.['units_released'], 2);
    assert.equal(expired?.['request_id'], 'order-req-e2e-1', 'request_id of the order request');
    const late = Number(expired?.['lateness_ms']);
    assert.ok(late >= 0 && late < 5_000, `lateness_ms ${late}`);
    const [completed] = completions(running, 'order-expiry', order.id);
    assert.equal(completed?.['result'], 'expired');
    assert.equal(completed?.['request_id'], 'order-req-e2e-1');
  });

  it('returns the stock once when the job runs again, or twice at the same time', async () => {
    const running = await start(['order-expiry']);
    const product = await productBySku(pool, 'FM-0005');
    const order = await placeOrder(pool, { productId: product.id, quantity: 3, expiresInMs: -1 });
    await producer.enqueueOrderExpiry({ id: order.id, expiresAt: order.expiresAt });
    await waitFor('the first run', () => completions(running, 'order-expiry', order.id)[0]);
    assert.equal(await available(pool, product.id), product.available);

    // Run the finished job again, as `retry()` from the runbook would.
    const job = await running.app.queues['order-expiry'].getJob(order.id);
    await job?.retry('completed');
    const second = await waitFor(
      'the second run',
      () => completions(running, 'order-expiry', order.id)[1],
    );
    assert.equal(second['result'], 'not_pending');
    assert.equal(await available(pool, product.id), product.available, 'not returned twice');
    assert.equal(await expiredCount(running), 1);

    // Two runs of the handler at the same moment, as two workers would (BR-P74).
    const other = await placeOrder(pool, { productId: product.id, quantity: 4, expiresInMs: -1 });
    const deps = { pool, metrics: running.workerMetrics, logger: silent };
    const results = await Promise.all([expireOrder(deps, other.id), expireOrder(deps, other.id)]);
    assert.deepEqual(results.map((r) => r.result).sort(), ['expired', 'not_pending']);
    assert.equal(await available(pool, product.id), product.available);
  });

  it('leaves a paid order and its stock alone (AC-S1-07-02)', async () => {
    const running = await start(['order-expiry']);
    const product = await productBySku(pool, 'FM-0006');
    const order = await placeOrder(pool, {
      productId: product.id,
      quantity: 1,
      status: 'paid',
      expiresInMs: -1,
    });
    await producer.enqueueOrderExpiry({ id: order.id, expiresAt: order.expiresAt });
    const completed = await waitFor(
      'the job',
      () => completions(running, 'order-expiry', order.id)[0],
    );
    assert.equal(completed['result'], 'not_pending');
    assert.equal((await orderRow(pool, order.id)).status, 'paid');
    assert.equal(await available(pool, product.id), product.available - 1);
    assert.equal(await expiredCount(running), 0);
  });

  it('logs order_not_found as warn and completes the job (BR-P73)', async () => {
    const running = await start(['order-expiry']);
    const missing = randomUUID();
    await producer.enqueueOrderExpiry({ id: missing, expiresAt: new Date() });
    const completed = await waitFor(
      'the job',
      () => completions(running, 'order-expiry', missing)[0],
    );
    assert.equal(completed['result'], 'order_not_found');
    assert.equal(completed['level'], 'warn');
    assert.equal(await running.app.queues['order-expiry'].getJobState(missing), 'completed');
  });
});

/**
 * Holds FOR NO KEY UPDATE on order rows until release(). An UPDATE of the order (the expiry job's,
 * or the callback's after its payment INSERT, whose foreign key check only needs KEY SHARE) waits
 * behind it. Waiters on a row are served in the order they came, so the test decides who goes first
 * while both transactions really run at the same time.
 */
async function holdOrderRows(orderIds: string[]) {
  const gate = createPool(testDatabaseConfig(), silent, 'flashmart-test-gate');
  const holders = await Promise.all(orderIds.map(() => gate.connect()));
  for (const [index, holder] of holders.entries()) {
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM orders WHERE id = $1 FOR NO KEY UPDATE', [orderIds[index]]);
  }
  return {
    async waitForBlocked(count: number): Promise<void> {
      await waitFor(`${count} transactions waiting for the order rows`, async () => {
        const { rows } = await gate.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE application_name IN ('flashmart-worker-test', $1) AND wait_event_type = 'Lock'`,
          [API_POOL_NAME],
        );
        return (rows[0]?.n ?? 0) >= count ? true : undefined;
      });
    },
    async release(): Promise<void> {
      for (const holder of holders) {
        await holder.query('ROLLBACK');
        holder.release();
      }
      await gate.end();
    },
  };
}

describe('expiry racing a payment callback (spec section 5.3)', () => {
  it('ends each order paid with its stock, or expired with its stock returned once', async (t) => {
    const running = await start(['order-expiry']);
    const product = await productBySku(pool, 'FM-0007');
    // The expiry job arrives first for the even orders, the callback for the odd ones. Which one
    // wins is up to PostgreSQL: a transaction that already holds a lock on the row (the callback's
    // KEY SHARE from its payment INSERT) does not queue behind the other waiters.
    const orders = await Promise.all(
      Array.from({ length: 4 }, () =>
        placeOrder(pool, { productId: product.id, quantity: 2, expiresInMs: -1 }),
      ),
    );
    const gate = await holdOrderRows(orders.map((order) => order.id));
    const callbacks: Promise<string>[] = [];
    try {
      let blocked = 0;
      for (const [index, order] of orders.entries()) {
        const expire = () =>
          producer.enqueueOrderExpiry({ id: order.id, expiresAt: order.expiresAt });
        const pay = () => {
          callbacks.push(payments.handle(successCallback(order.id, 2 * 100_000)));
          return Promise.resolve(true);
        };
        for (const step of index % 2 === 0 ? [expire, pay] : [pay, expire]) {
          await step();
          blocked += 1;
          await gate.waitForBlocked(blocked);
        }
      }
    } finally {
      await gate.release();
    }
    assert.deepEqual(await Promise.all(callbacks), [
      'processed',
      'processed',
      'processed',
      'processed',
    ]);
    for (const order of orders) {
      await waitFor('the expiry job', () => completions(running, 'order-expiry', order.id)[0]);
    }

    let paid = 0;
    for (const order of orders) {
      const { status } = await orderRow(pool, order.id);
      const [result] = completions(running, 'order-expiry', order.id).map((l) => l['result']);
      const { rows } = await pool.query('SELECT 1 FROM payments WHERE order_id = $1', [order.id]);
      assert.equal(rows.length, 1, 'the payment is recorded either way (D2)');
      // The api queues order-paid only when its callback moved the order to paid, so the queue
      // tells who won, independently of the final status.
      const callbackWon = (await running.app.queues['order-paid'].getJob(order.id)) !== undefined;
      // Exactly one of the two transactions changed the order, never both.
      if (callbackWon) {
        paid += 1;
        assert.deepEqual([status, result], ['paid', 'not_pending'], `callback won: ${order.id}`);
      } else {
        assert.deepEqual([status, result], ['expired', 'expired'], `expiry won: ${order.id}`);
      }
    }
    t.diagnostic(`callback won ${paid} of ${orders.length}, expiry won ${orders.length - paid}`);
    // Paid orders keep their units; expired ones gave them back, and only once.
    assert.equal(await available(pool, product.id), product.available - 2 * paid);
    assert.equal(await expiredCount(running), orders.length - paid);
  });
});

describe('confirmation e-mail of a paid order (AC-S1-07-05)', () => {
  it('sends exactly one e-mail, even when the callback comes twice and order-paid runs again', async () => {
    const running = await start(['order-paid', 'email']);
    const product = await productBySku(pool, 'FM-0008');
    const order = await placeOrder(pool, { productId: product.id, quantity: 2 });
    const callback = successCallback(order.id, 2 * 100_000);
    // The callback request's id travels into order-paid, then into the e-mail job (BR-P64).
    const first = await runWithRequestContext({ requestId: 'pay-req-e2e-1' }, () =>
      payments.handle(callback),
    );
    assert.equal(first, 'processed');
    assert.equal(await payments.handle(callback), 'duplicate');

    const messageId = `order-confirmation-${order.id}@flashmart.test`;
    const messages = await waitFor(
      'the e-mail in Mailpit',
      async () => {
        const found = await mailpitMessages(messageId);
        return found.length > 0 ? found : undefined;
      },
      10_000,
    );
    assert.equal(messages.length, 1);
    const [message] = messages;
    assert.deepEqual(
      message?.To.map((to) => to.Address),
      ['customer@flashmart.test'],
    );
    assert.ok(message?.Subject.includes(order.id), message?.Subject);
    assert.deepEqual((await mailpitHeaders(message?.ID ?? ''))['Message-Id'], [`<${messageId}>`]);

    const [sent] = running.log.events('email.sent');
    assert.equal(sent?.['order_id'], order.id);
    assert.equal(sent?.['request_id'], 'pay-req-e2e-1');
    const written = JSON.stringify(running.log.lines());
    assert.doesNotMatch(written, /customer@flashmart\.test/, 'no address in the logs');
    assert.doesNotMatch(written, /đã thanh toán/, 'no subject in the logs');
    assert.doesNotMatch(written, /Tổng cộng/, 'no text in the logs');

    // order-paid runs again: the e-mail job id is taken, so nothing new is sent (BR-P77).
    const orderPaid = await running.app.queues['order-paid'].getJob(order.id);
    await orderPaid?.retry('completed');
    const again = await waitFor(
      'the second order-paid run',
      () => completions(running, 'order-paid', order.id)[1],
    );
    assert.equal(again['result'], 'email_queued');
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    assert.equal((await mailpitMessages(messageId)).length, 1, 'still exactly one e-mail');
    assert.equal(running.log.events('email.sent').length, 1);
    const email = await running.app.queues.email.getJob(`order-confirmation-${order.id}`);
    assert.equal(email?.attemptsMade, 1);
  });
});
