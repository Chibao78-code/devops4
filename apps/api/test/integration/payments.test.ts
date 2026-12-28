import { closeServer } from '@flashmart/telemetry';
import { createPaymentMock, type PaymentMock } from '@flashmart/payment-mock';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Pool } from 'pg';
import type { ProductView } from '../../src/catalog.ts';
import { createPool } from '../../src/db/client.ts';
import type { OrderView, PlacedOrder } from '../../src/orders.ts';
import {
  memoryLogger,
  prepareDatabase,
  seriesValue,
  silentLogger,
  startApi,
  type MemoryLogger,
  type TestApi,
} from './api.ts';
import { startFakePayments, type FakePayments } from './fake-payments.ts';
import { TEST_HMAC_SECRET, testDatabaseConfig } from './harness.ts';

const OTHER_SECRET = 'another-integration-secret-0123456789';

let api: TestApi;
let gateway: FakePayments;
let product: ProductView;
let log: MemoryLogger;

before(async () => {
  await prepareDatabase();
  gateway = await startFakePayments();
  log = memoryLogger();
  api = await startApi({ paymentBaseUrl: gateway.url, logger: log.logger });
  const { products } = (await (await fetch(`${api.url}/api/public/products`)).json()) as {
    products: ProductView[];
  };
  product = products.find((p) => p.sku === 'FM-0010') as ProductView;
});
after(async () => {
  await api.close();
  await gateway.close();
});

async function placeOrder(quantity = 1, shop: TestApi = api): Promise<PlacedOrder> {
  const res = await fetch(`${shop.url}/api/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      customer_ref: randomUUID(),
      items: [{ product_id: product.id, quantity }],
    }),
  });
  assert.equal(res.status, 201);
  return (await res.json()) as PlacedOrder;
}

/** A PaymentCallback body like payment-mock's: the six fields in contract order. */
function callbackBody(
  order: { order_id: string; total_vnd: number },
  status: 'succeeded' | 'failed',
  overrides: { amount_vnd?: number; completed_at?: string } = {},
): string {
  return JSON.stringify({
    provider_txn_id: `txn_${randomBytes(16).toString('hex')}`,
    session_id: randomUUID(),
    order_id: order.order_id,
    status,
    amount_vnd: overrides.amount_vnd ?? order.total_vnd,
    completed_at: overrides.completed_at ?? new Date().toISOString(),
  });
}

const nowSeconds = () => Math.floor(Date.now() / 1000);
/**
 * Resolves just after the wall clock enters a new second. The test and the api both floor Date.now() to
 * seconds: a timestamp signed late in one second and checked in the next is one second closer for the api,
 * so "301 s ahead" became 300 s and was accepted (BUG-011). Signing early in a second avoids that.
 */
const startOfNextSecond = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 1005 - (Date.now() % 1000)));
const hmacHex = (data: string, secret = TEST_HMAC_SECRET) =>
  createHmac('sha256', secret).update(data).digest('hex');

/** X-Timestamp and X-Signature as payment-mock sends them (BR-P21). */
function signed(
  body: string,
  options: { timestamp?: number; secret?: string } = {},
): Record<string, string> {
  const timestamp = String(options.timestamp ?? nowSeconds());
  return {
    'x-timestamp': timestamp,
    'x-signature': `sha256=${hmacHex(`${timestamp}.${body}`, options.secret)}`,
  };
}

function send(body: string, headers: Record<string, string>, shop: TestApi = api) {
  return fetch(`${shop.url}/api/payments/callback`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
}

/** Sends a correctly signed callback and returns its `result`; fails unless the api answers 200. */
async function deliver(body: string, extraHeaders: Record<string, string> = {}): Promise<string> {
  const res = await send(body, { ...signed(body), ...extraHeaders });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  return ((await res.json()) as { result: string }).result;
}

const txnOf = (body: string) => (JSON.parse(body) as { provider_txn_id: string }).provider_txn_id;

async function orderView(id: string, shop: TestApi = api): Promise<OrderView> {
  return (await (await fetch(`${shop.url}/api/orders/${id}`)).json()) as OrderView;
}

async function available(): Promise<number> {
  const { rows } = await api.pool.query<{ available: number }>(
    'SELECT available FROM inventory WHERE product_id = $1',
    [product.id],
  );
  return rows[0]?.available ?? -1;
}

async function paymentRows(where: { orderId?: string; providerTxnId?: string }): Promise<number> {
  const { rows } = await api.pool.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM payments WHERE order_id = $1 OR provider_txn_id = $2',
    [where.orderId ?? randomUUID(), where.providerTxnId ?? ''],
  );
  return rows[0]?.n ?? -1;
}

const metric = async (name: string, labels: Record<string, string> = {}, shop: TestApi = api) =>
  (await seriesValue(shop.metrics, name, labels)) ?? 0;
const callbacks = (result: string, shop: TestApi = api) =>
  metric('flashmart_payment_callbacks_total', { result }, shop);

/** Counters of the decision table (spec section 5.2), to compare before and after a step. */
async function counters(shop: TestApi = api) {
  return {
    processed: await callbacks('processed', shop),
    duplicate: await callbacks('duplicate', shop),
    invalidSignature: await callbacks('invalid_signature', shop),
    paid: await metric('flashmart_orders_paid_total', {}, shop),
    revenue: await metric('flashmart_revenue_vnd_total', {}, shop),
    closedFailed: await metric('flashmart_orders_closed_total', { reason: 'payment_failed' }, shop),
    confirmations: await metric('flashmart_payment_confirmation_seconds_count', {}, shop),
  };
}

/** Log lines of `event` written for `orderId`. */
const eventsFor = (event: string, orderId: string) =>
  log.events(event).filter((line) => line['order_id'] === orderId);

/**
 * What the worker's order-expiry job does to a pending order (architecture.md section 5.4,
 * S1-07): a stand-in, so the race of spec section 5.3 can be tested without the worker.
 */
async function expireOrder(pool: Pool, orderId: string): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const expired = await client.query(
      `UPDATE orders SET status = 'expired', closed_at = now(), close_reason = 'expired'
        WHERE id = $1 AND status = 'pending_payment' RETURNING id`,
      [orderId],
    );
    if (expired.rowCount === 1) {
      await client.query(
        `UPDATE inventory AS i SET available = i.available + oi.quantity, updated_at = now()
           FROM order_items AS oi WHERE oi.order_id = $1 AND i.product_id = oi.product_id`,
        [orderId],
      );
    }
    await client.query('COMMIT');
    return expired.rowCount === 1;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Holds FOR UPDATE on an order row until release(). The payment INSERT needs KEY SHARE on that row
 * for its foreign key, so concurrent copies of a callback all get inside their transaction and wait
 * there: they really overlap instead of running one after the other (spec section 5.3).
 */
async function holdOrderRow(orderId: string) {
  const pool = createPool(testDatabaseConfig(), silentLogger, 'flashmart-test-gate');
  const holder = await pool.connect();
  await holder.query('BEGIN');
  await holder.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
  let released = false;
  return {
    /** Waits until `count` connections of the api under test wait for a lock. */
    async waitForBlockedApiConnections(count: number): Promise<void> {
      const deadline = Date.now() + 10_000;
      for (;;) {
        // A separate connection: pg_stat_activity is frozen inside a transaction.
        const { rows } = await pool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE application_name = 'flashmart-api-test' AND wait_event_type = 'Lock'`,
        );
        const blocked = rows[0]?.n ?? 0;
        if (blocked >= count) return;
        if (Date.now() > deadline)
          throw new Error(`only ${blocked} of ${count} copies are waiting`);
        await sleep(10);
      }
    },
    async release(): Promise<void> {
      if (released) return;
      released = true;
      await holder.query('ROLLBACK');
      holder.release();
      await pool.end();
    },
  };
}

describe('POST /api/payments/callback signature (AC-S1-05-10, AC-S1-05-11)', () => {
  it('refuses another key, a changed byte, a missing signature and a body-only HMAC with one 401', async () => {
    const order = await placeOrder();
    const body = callbackBody(order, 'succeeded');
    const timestamp = String(nowSeconds());
    const index = body.lastIndexOf('Z"}') - 1;
    const tampered = `${body.slice(0, index)}${body[index] === '0' ? '1' : '0'}${body.slice(index + 1)}`;
    const bodyOnly = `sha256=${hmacHex(body)}`;
    const cases: [string, string, Record<string, string>][] = [
      ['signature_mismatch', body, signed(body, { secret: OTHER_SECRET })],
      ['signature_mismatch', tampered, signed(body)],
      ['missing_header', body, { 'x-timestamp': timestamp }],
      ['signature_mismatch', body, { 'x-timestamp': timestamp, 'x-signature': bodyOnly }],
    ];
    const before = await counters();
    const eventsBefore = log.events('payment.callback.invalid_signature').length;
    const signatures = cases.map(([, , headers]) => headers['x-signature']).filter(Boolean);

    for (const [reason, sent, headers] of cases) {
      const res = await send(sent, headers);
      assert.equal(res.status, 401, reason);
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
      assert.equal(await res.text(), '{"error":"invalid_signature"}', 'same body for every reason');
    }

    const now = await counters();
    assert.equal(now.invalidSignature, before.invalidSignature + 4);
    assert.equal(now.processed, before.processed);
    assert.equal(await paymentRows({ orderId: order.order_id }), 0);
    assert.equal((await orderView(order.order_id)).status, 'pending_payment');
    const events = log.events('payment.callback.invalid_signature').slice(eventsBefore);
    assert.deepEqual(
      events.map((e) => [e['level'], e['msg'], e['reason'], e['body_bytes']]),
      cases.map(([reason, sent]) => [
        'warn',
        'payment.callback.invalid_signature',
        reason,
        Buffer.byteLength(sent),
      ]),
    );
    const written = JSON.stringify(log.lines());
    for (const signature of signatures) {
      assert.ok(!written.includes(String(signature).slice(7)), 'no signature value in the logs');
    }
  });

  it('names malformed headers: no sha256= prefix, upper-case hex, a timestamp that is no number', async () => {
    const body = callbackBody(await placeOrder(), 'succeeded');
    const good = signed(body);
    const hex = String(good['x-signature']).slice('sha256='.length);
    const eventsBefore = log.events('payment.callback.invalid_signature').length;
    for (const headers of [
      { ...good, 'x-signature': hex },
      { ...good, 'x-signature': `sha256=${hex.toUpperCase()}` },
      { ...good, 'x-timestamp': `${good['x-timestamp']}.0` },
    ]) {
      assert.equal((await send(body, headers)).status, 401);
    }
    assert.deepEqual(
      log
        .events('payment.callback.invalid_signature')
        .slice(eventsBefore)
        .map((e) => e['reason']),
      ['malformed_header', 'malformed_header', 'malformed_header'],
    );
  });

  it('refuses a timestamp 301 s away in either direction, accepts one 290 s old (AC-S1-05-11)', async () => {
    const eventsBefore = log.events('payment.callback.invalid_signature').length;
    const old = callbackBody(await placeOrder(), 'succeeded');
    assert.equal((await send(old, signed(old, { timestamp: nowSeconds() - 301 }))).status, 401);
    const ahead = callbackBody(await placeOrder(), 'succeeded');
    await startOfNextSecond();
    assert.equal((await send(ahead, signed(ahead, { timestamp: nowSeconds() + 301 }))).status, 401);
    assert.deepEqual(
      log
        .events('payment.callback.invalid_signature')
        .slice(eventsBefore)
        .map((e) => e['reason']),
      ['timestamp_out_of_window', 'timestamp_out_of_window'],
    );

    const order = await placeOrder();
    const recent = callbackBody(order, 'succeeded');
    const res = await send(recent, signed(recent, { timestamp: nowSeconds() - 290 }));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { result: 'processed' });
    assert.equal((await orderView(order.order_id)).status, 'paid');
  });

  it('does not re-sign parsed JSON: the bytes on the wire are what counts (BR-P24)', async () => {
    const order = await placeOrder();
    const compact = callbackBody(order, 'succeeded');
    const pretty = JSON.stringify(JSON.parse(compact), null, 2);
    assert.equal((await send(pretty, signed(compact))).status, 401);
    assert.equal(await paymentRows({ orderId: order.order_id }), 0);
  });

  it('refuses a body over 16 KiB with 413 before the signature check (BR-P23 step 1)', async () => {
    const body = JSON.stringify({ padding: 'x'.repeat(16 * 1024) });
    const before = await counters();
    const eventsBefore = log.events('payment.callback.invalid_signature').length;
    const res = await send(body, signed(body));
    assert.equal(res.status, 413);
    assert.equal((await counters()).invalidSignature, before.invalidSignature);
    assert.equal(log.events('payment.callback.invalid_signature').length, eventsBefore);
  });
});

describe('POST /api/payments/callback decision table (spec section 5.2)', () => {
  it('marks a pending order paid for a matching success (AC-S1-06-01)', async () => {
    const order = await placeOrder(2);
    const body = callbackBody(order, 'succeeded');
    const before = await counters();
    assert.equal(await deliver(body), 'processed');

    const view = await orderView(order.order_id);
    assert.equal(view.status, 'paid');
    assert.ok(view.paid_at);
    assert.equal(await paymentRows({ providerTxnId: txnOf(body) }), 1);
    const now = await counters();
    assert.equal(now.processed, before.processed + 1);
    assert.equal(now.paid, before.paid + 1);
    assert.equal(now.revenue, before.revenue + order.total_vnd);
    assert.equal(now.confirmations, before.confirmations + 1);
    const [paid] = eventsFor('order.paid', order.order_id);
    assert.equal(paid?.['msg'], 'order.paid');
    assert.equal(paid?.['provider_txn_id'], txnOf(body));
    assert.equal(paid?.['amount_vnd'], order.total_vnd);
    assert.ok(Number.isInteger(paid?.['confirmation_ms']));
    const { rows } = await api.pool.query<{ raw: Record<string, unknown> }>(
      'SELECT raw FROM payments WHERE provider_txn_id = $1',
      [txnOf(body)],
    );
    assert.deepEqual(rows[0]?.raw, JSON.parse(body), 'payments.raw keeps the parsed callback');
  });

  it('answers 200 duplicate for the same callback signed again, changing nothing (AC-S1-06-02)', async () => {
    const order = await placeOrder();
    const body = callbackBody(order, 'succeeded');
    assert.equal(await deliver(body), 'processed');
    const paidAt = (await orderView(order.order_id)).paid_at;
    const before = await counters();

    // A retry: same bytes, a new X-Timestamp and signature (BR-P25), attempt number 2.
    await sleep(1_100);
    assert.equal(await deliver(body, { 'x-callback-attempt': '2' }), 'duplicate');

    const view = await orderView(order.order_id);
    assert.equal(view.status, 'paid');
    assert.equal(view.paid_at, paidAt, 'paid_at did not change');
    assert.equal(await paymentRows({ providerTxnId: txnOf(body) }), 1);
    const now = await counters();
    assert.equal(now.duplicate, before.duplicate + 1);
    assert.equal(now.processed, before.processed);
    assert.equal(now.paid, before.paid);
    assert.equal(now.revenue, before.revenue);
    assert.equal(now.confirmations, before.confirmations);
    const [duplicate] = eventsFor('payment.callback.duplicate', order.order_id);
    assert.equal(duplicate?.['level'], 'info');
    assert.equal(duplicate?.['provider_txn_id'], txnOf(body));
    assert.equal(duplicate?.['attempt'], 2);
  });

  it('processes exactly one of 10 copies arriving at the same time (AC-S1-06-03)', async () => {
    const order = await placeOrder();
    const body = callbackBody(order, 'succeeded');
    const before = await counters();
    const gate = await holdOrderRow(order.order_id);
    const copies = Promise.all(Array.from({ length: 10 }, () => deliver(body)));
    try {
      // Every copy is inside its transaction, past any check it makes before the INSERT.
      await gate.waitForBlockedApiConnections(10);
    } finally {
      await gate.release();
    }
    const results = await copies;
    assert.equal(results.filter((r) => r === 'processed').length, 1, results.join(','));
    assert.equal(results.filter((r) => r === 'duplicate').length, 9);
    assert.equal(await paymentRows({ providerTxnId: txnOf(body) }), 1);
    assert.equal((await orderView(order.order_id)).status, 'paid');
    const now = await counters();
    assert.equal(now.processed, before.processed + 1);
    assert.equal(now.duplicate, before.duplicate + 9);
    assert.equal(now.paid, before.paid + 1);
  });

  it('closes the order and returns its stock for a failed payment (AC-S1-06-04)', async () => {
    const stockBefore = await available();
    const order = await placeOrder(2);
    assert.equal(await available(), stockBefore - 2);
    const before = await counters();
    assert.equal(await deliver(callbackBody(order, 'failed')), 'processed');

    const view = await orderView(order.order_id);
    assert.equal(view.status, 'payment_failed');
    assert.equal(view.close_reason, 'payment_failed');
    assert.ok(view.closed_at);
    assert.equal(await available(), stockBefore);
    const now = await counters();
    assert.equal(now.processed, before.processed + 1);
    assert.equal(now.closedFailed, before.closedFailed + 1);
    assert.equal(now.confirmations, before.confirmations, 'no confirmation for a failure');
    assert.equal(now.paid, before.paid);
    assert.equal(eventsFor('order.payment_failed', order.order_id)[0]?.['units_released'], 2);
  });

  it('returns the stock of a failed payment once, even when delivered twice', async () => {
    const stockBefore = await available();
    const order = await placeOrder(2);
    const body = callbackBody(order, 'failed');
    assert.equal(await deliver(body), 'processed');
    assert.equal(await deliver(body), 'duplicate');
    assert.equal(await available(), stockBefore, 'stock returned once, not twice');
  });

  it('keeps the first result when a later callback reuses the provider_txn_id', async () => {
    const order = await placeOrder();
    const reserved = await available();
    const success = callbackBody(order, 'succeeded');
    const failure = success.replace('"succeeded"', '"failed"');
    assert.equal(await deliver(success), 'processed');
    assert.equal(await deliver(failure), 'duplicate');
    assert.equal((await orderView(order.order_id)).status, 'paid');
    assert.equal(await available(), reserved, 'the paid stock was not released');
  });

  it('records a payment of another amount without changing the order (AC-S1-06-05)', async () => {
    const order = await placeOrder();
    const body = callbackBody(order, 'succeeded', { amount_vnd: 1_000 });
    const before = await counters();
    assert.equal(await deliver(body), 'processed');
    assert.equal(await paymentRows({ providerTxnId: txnOf(body) }), 1);
    assert.equal((await orderView(order.order_id)).status, 'pending_payment');
    const now = await counters();
    assert.equal(now.processed, before.processed + 1);
    assert.equal(now.paid, before.paid);
    assert.equal(now.confirmations, before.confirmations);
    const [mismatch] = eventsFor('payment.callback.amount_mismatch', order.order_id);
    assert.equal(mismatch?.['level'], 'error');
    assert.equal(mismatch?.['expected_vnd'], order.total_vnd);
    assert.equal(mismatch?.['received_vnd'], 1_000);
    assert.equal(mismatch?.['provider_txn_id'], txnOf(body));
  });

  it('applies the amount check to a failed payment too: the order waits for its expiry (BR-P32)', async () => {
    const order = await placeOrder();
    const reserved = await available();
    const body = callbackBody(order, 'failed', { amount_vnd: order.total_vnd + 1 });
    assert.equal(await deliver(body), 'processed');
    assert.equal((await orderView(order.order_id)).status, 'pending_payment');
    assert.equal(await available(), reserved, 'stock stays reserved until the order expires');
    assert.equal(eventsFor('payment.callback.amount_mismatch', order.order_id).length, 1);
  });

  it('records a success for an expired order and leaves it expired (AC-S1-06-06, TL D2)', async () => {
    const order = await placeOrder();
    assert.equal(await expireOrder(api.pool, order.order_id), true);
    const stockAfterExpiry = await available();
    const before = await counters();
    const body = callbackBody(order, 'succeeded');
    assert.equal(await deliver(body), 'processed');

    assert.equal(await paymentRows({ providerTxnId: txnOf(body) }), 1);
    assert.equal((await orderView(order.order_id)).status, 'expired');
    assert.equal(await available(), stockAfterExpiry);
    const now = await counters();
    assert.equal(now.processed, before.processed + 1);
    assert.equal(now.paid, before.paid);
    assert.equal(now.confirmations, before.confirmations);
    const [late] = eventsFor('payment.callback.order_not_pending', order.order_id);
    assert.equal(late?.['level'], 'warn');
    assert.equal(late?.['order_status'], 'expired');
    assert.equal(late?.['payment_status'], 'succeeded');
    assert.equal(late?.['provider_txn_id'], txnOf(body));
  });

  it('leaves a paid order and its stock alone when a failure with another txn follows (BR-P35)', async () => {
    const order = await placeOrder();
    assert.equal(await deliver(callbackBody(order, 'succeeded')), 'processed');
    const reserved = await available();
    assert.equal(await deliver(callbackBody(order, 'failed')), 'processed');
    assert.equal((await orderView(order.order_id)).status, 'paid');
    assert.equal(await available(), reserved);
    const [late] = eventsFor('payment.callback.order_not_pending', order.order_id);
    assert.deepEqual([late?.['order_status'], late?.['payment_status']], ['paid', 'failed']);
  });

  it('ends each of 50 orders paid or expired when expiry and callback race (AC-S1-06-07)', async () => {
    const placed: PlacedOrder[] = [];
    for (let i = 0; i < 50; i++) placed.push(await placeOrder());
    const stockBefore = await available();
    const before = await counters();
    const worker = createPool(testDatabaseConfig(), silentLogger, 'flashmart-expiry-stand-in');
    try {
      const results = await Promise.all(
        placed.map(async (order) => {
          const body = callbackBody(order, 'succeeded');
          const [expired, result] = await Promise.all([
            expireOrder(worker, order.order_id),
            deliver(body),
          ]);
          return { expired, result };
        }),
      );
      assert.ok(results.every((r) => r.result === 'processed'));
      const { rows } = await api.pool.query<{ status: string; n: number }>(
        'SELECT status, count(*)::int AS n FROM orders WHERE id = ANY($1) GROUP BY status',
        [placed.map((order) => order.order_id)],
      );
      const byStatus = Object.fromEntries(rows.map((row) => [row.status, row.n]));
      const expired = results.filter((r) => r.expired).length;
      assert.equal(
        (byStatus['paid'] ?? 0) + (byStatus['expired'] ?? 0),
        50,
        JSON.stringify(byStatus),
      );
      assert.equal(byStatus['expired'] ?? 0, expired);
      assert.equal(
        await available(),
        stockBefore + expired,
        'stock returned once per expired order',
      );
      assert.equal((await counters()).paid, before.paid + (byStatus['paid'] ?? 0));
    } finally {
      await worker.end();
    }
  });

  it('answers 400 and 404 for a signed bad body or an unknown order, writing nothing (AC-S1-06-08)', async () => {
    const order = await placeOrder();
    const before = await counters();
    const rejectedBefore = log.events('payment.callback.rejected').length;

    const badStatus = callbackBody(order, 'succeeded').replace('"succeeded"', '"paid"');
    const res400 = await send(badStatus, signed(badStatus));
    assert.equal(res400.status, 400);
    assert.equal(((await res400.json()) as { error: string }).error, 'validation_failed');
    const notJson = '{"provider_txn_id":';
    assert.equal((await send(notJson, signed(notJson))).status, 400);

    const unknownOrder = { order_id: randomUUID(), total_vnd: order.total_vnd };
    const unknown = callbackBody(unknownOrder, 'succeeded');
    const res404 = await send(unknown, signed(unknown));
    assert.equal(res404.status, 404);
    assert.equal(((await res404.json()) as { error: string }).error, 'order_not_found');

    assert.equal(await paymentRows({ orderId: order.order_id }), 0);
    assert.equal(await paymentRows({ providerTxnId: txnOf(unknown) }), 0);
    assert.deepEqual(await counters(), before, 'no callback metric changed');
    const rejected = log.events('payment.callback.rejected').slice(rejectedBefore);
    assert.deepEqual(
      rejected.map((e) => [e['level'], e['reason'], e['order_id'], e['provider_txn_id']]),
      [
        ['error', 'invalid_body', order.order_id, txnOf(badStatus)],
        ['error', 'invalid_body', undefined, undefined],
        ['error', 'order_not_found', unknownOrder.order_id, txnOf(unknown)],
      ],
    );
  });

  it('measures paid_at minus completed_at: 3 s lands in le="5", not le="2" (AC-S1-06-09)', async () => {
    const bucket = (le: string) => metric('flashmart_payment_confirmation_seconds_bucket', { le });
    const [le2, le5] = [await bucket('2'), await bucket('5')];
    const order = await placeOrder();
    const completedAt = new Date(Date.now() - 3_000).toISOString();
    assert.equal(
      await deliver(callbackBody(order, 'succeeded', { completed_at: completedAt })),
      'processed',
    );
    assert.equal(await bucket('5'), le5 + 1);
    assert.equal(await bucket('2'), le2);
    const confirmationMs = Number(eventsFor('order.paid', order.order_id)[0]?.['confirmation_ms']);
    assert.ok(
      confirmationMs >= 3_000 && confirmationMs < 4_000,
      `confirmation_ms ${confirmationMs}`,
    );
    const { rows } = await api.pool.query<{ ms: number }>(
      `SELECT (extract(epoch FROM paid_at) * 1000 - $2::float8)::int AS ms FROM orders WHERE id = $1`,
      [order.order_id, Date.parse(completedAt)],
    );
    assert.ok(
      Math.abs((rows[0]?.ms ?? 0) - confirmationMs) <= 1,
      'measured from paid_at in the database',
    );
  });
});

/** api and the real payment-mock wired to each other on free ports. */
async function startShopWithGateway(
  options: {
    pool?: Pool;
    shopLog?: MemoryLogger;
    gatewayLog?: MemoryLogger;
    backoffBaseMs?: number;
    maxAttempts?: number;
  } = {},
) {
  // payment-mock needs the api URL for callbacks and the api needs payment-mock's URL:
  // open payment-mock's port first, start the api, then attach payment-mock's handler.
  const mockServer: Server = createServer();
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockUrl = `http://127.0.0.1:${(mockServer.address() as AddressInfo).port}`;
  const shop = await startApi({
    paymentBaseUrl: mockUrl,
    ...(options.pool === undefined ? {} : { pool: options.pool }),
    logger: (options.shopLog ?? memoryLogger()).logger,
  });
  const mock: PaymentMock = createPaymentMock({
    logger: (options.gatewayLog ?? memoryLogger('payment-mock')).logger,
    appEnv: 'local',
    chaosEnabled: true,
    chaosToken: 'e2e-test-chaos-token-0123',
    secret: TEST_HMAC_SECRET,
    callbackUrl: `${shop.url}/api/payments/callback`,
    callbackDelayMs: 0,
    callbackTimeoutMs: 2_000,
    callbackMaxAttempts: options.maxAttempts ?? 3,
    callbackBackoffBaseMs: options.backoffBaseMs ?? 50,
    callbackBackoffMaxMs: 2_000,
  });
  mockServer.on('request', mock.app);
  return {
    shop,
    mock,
    mockUrl,
    async close() {
      await mock.callbacks.close();
      await closeServer(mockServer);
      await shop.close();
    },
  };
}

async function placeOrderThrough(shopUrl: string, requestId: string): Promise<PlacedOrder> {
  const res = await fetch(`${shopUrl}/api/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-request-id': requestId },
    body: JSON.stringify({
      // A new customer per order: the 10 orders per customer_ref per 60 s of BR-A22 outlive a run in
      // Redis, so a fixed value made a fourth run within a minute answer 429 (BUG-012).
      customer_ref: randomUUID(),
      items: [{ product_id: product.id, quantity: 1 }],
    }),
  });
  assert.equal(res.status, 201);
  return (await res.json()) as PlacedOrder;
}

describe('checkout through the real payment-mock (S1-05, S1-06 end to end)', () => {
  let pair: Awaited<ReturnType<typeof startShopWithGateway>>;
  let shopLog: MemoryLogger;

  before(async () => {
    shopLog = memoryLogger();
    pair = await startShopWithGateway({ shopLog });
  });
  after(() => pair.close());

  it('order -> payment page -> pay -> signed callback -> order paid, under one request id', async () => {
    const placed = await placeOrderThrough(pair.shop.url, 'e2e-order-request-1');
    const page = await fetch(`${pair.mockUrl}${placed.pay_url}`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), new RegExp(placed.order_id));

    const paid = await fetch(`${pair.mockUrl}${placed.pay_url}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'status=succeeded',
      redirect: 'manual',
    });
    assert.equal(paid.status, 303);
    assert.equal(paid.headers.get('location'), `/orders/${placed.order_id}`);

    await pair.mock.callbacks.idle();
    assert.equal((await orderView(placed.order_id, pair.shop)).status, 'paid');
    assert.equal(await callbacks('processed', pair.shop), 1);
    // The callback carries the request id of the order (BR-P05, BR-P17, plan section 1.3).
    const [orderPaid] = shopLog.events('order.paid');
    assert.equal(orderPaid?.['order_id'], placed.order_id);
    assert.equal(orderPaid?.['request_id'], 'e2e-order-request-1');
  });

  it('chaos payment_duplicate_rate = 1: the order is paid once and one duplicate is counted', async () => {
    const before = await counters(pair.shop);
    assert.equal(pair.mock.chaos.update({ payment_duplicate_rate: 1 }).ok, true);
    try {
      const placed = await placeOrderThrough(pair.shop.url, 'e2e-order-request-2');
      const sessionId = placed.pay_url.slice('/pay/'.length);
      const res = await fetch(`${pair.mockUrl}/pay/${sessionId}/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'succeeded' }),
      });
      assert.equal(res.status, 200);
      await pair.mock.callbacks.idle();

      assert.equal((await orderView(placed.order_id, pair.shop)).status, 'paid');
      const now = await counters(pair.shop);
      assert.equal(now.processed, before.processed + 1);
      assert.equal(now.duplicate, before.duplicate + 1);
      assert.equal(now.paid, before.paid + 1);
      assert.equal(await paymentRows({ orderId: placed.order_id }), 1);
    } finally {
      pair.mock.chaos.reset();
    }
  });
});

/** A TCP proxy in front of PostgreSQL that can cut every connection, to simulate an outage. */
async function startPostgresProxy(target: { host: string; port: number }) {
  const sockets = new Set<Socket>();
  let reachable = true;
  const server = createTcpServer((client) => {
    if (!reachable) {
      client.destroy();
      return;
    }
    const upstream = connect(target.port, target.host);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', () => undefined);
      socket.on('close', () => {
        sockets.delete(socket);
        client.destroy();
        upstream.destroy();
      });
    }
    client.pipe(upstream);
    upstream.pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const cut = () => {
    for (const socket of sockets) socket.destroy();
  };
  return {
    port: (server.address() as AddressInfo).port,
    down() {
      reachable = false;
      cut();
    },
    up() {
      reachable = true;
    },
    close: () =>
      new Promise<void>((resolve) => {
        cut();
        server.close(() => resolve());
      }),
  };
}

describe('database outage (AC-S1-06-10, BR-P36)', () => {
  it('answers 500 without counting anything, and the gateway retry is processed once PostgreSQL is back', async () => {
    const config = testDatabaseConfig();
    const proxy = await startPostgresProxy({
      host: config.POSTGRES_HOST,
      port: config.POSTGRES_PORT,
    });
    const pool = createPool(
      { ...config, POSTGRES_PORT: proxy.port },
      silentLogger,
      'flashmart-api-test-proxy',
    );
    const gatewayLog = memoryLogger('payment-mock');
    const pair = await startShopWithGateway({
      pool,
      gatewayLog,
      backoffBaseMs: 500,
      maxAttempts: 5,
    });
    try {
      const placed = await placeOrderThrough(pair.shop.url, 'e2e-outage');
      const before = await counters(pair.shop);
      proxy.down();
      const res = await fetch(`${pair.mockUrl}${placed.pay_url}/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'succeeded' }),
      });
      assert.equal(res.status, 200);

      const failedAttempts = () => gatewayLog.events('payment.callback.attempt_failed');
      while (failedAttempts().length === 0) await sleep(5);
      assert.equal(failedAttempts()[0]?.['reason'], 'http_500');
      assert.deepEqual(await counters(pair.shop), before, 'a rolled back callback counts nothing');
      proxy.up();

      await pair.mock.callbacks.idle();
      const delivered = gatewayLog.events('payment.callback.delivered');
      assert.equal(delivered.length, 1);
      assert.ok(Number(delivered[0]?.['attempt']) >= 2, 'delivered by a retry');
      assert.equal((await orderView(placed.order_id, pair.shop)).status, 'paid');
      const now = await counters(pair.shop);
      assert.equal(now.processed, before.processed + 1);
      assert.equal(now.duplicate, before.duplicate);
      assert.equal(now.paid, before.paid + 1);
    } finally {
      await pair.close();
      await pool.end();
      await proxy.close();
    }
  });
});
