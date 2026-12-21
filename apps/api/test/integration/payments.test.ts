import { createLogger } from '@flashmart/telemetry';
import { createPaymentMock, type PaymentMock } from '@flashmart/payment-mock';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import type { ProductView } from '../../src/catalog.ts';
import type { OrderView, PlacedOrder } from '../../src/orders.ts';
import { prepareDatabase, seriesValue, startApi, type TestApi } from './api.ts';
import { startFakePayments, type FakePayments } from './fake-payments.ts';
import { TEST_HMAC_SECRET } from './harness.ts';

let api: TestApi;
let gateway: FakePayments;
let product: ProductView;

before(async () => {
  await prepareDatabase();
  gateway = await startFakePayments();
  api = await startApi({ paymentBaseUrl: gateway.url });
  const { products } = (await (await fetch(`${api.url}/api/public/products`)).json()) as {
    products: ProductView[];
  };
  product = products.find((p) => p.sku === 'FM-0010') as ProductView;
});
after(async () => {
  await api.close();
  await gateway.close();
});

async function placeOrder(quantity = 1): Promise<PlacedOrder> {
  const res = await fetch(`${api.url}/api/orders`, {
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

function callbackFor(order: PlacedOrder, status: 'succeeded' | 'failed', amount = order.total_vnd) {
  return JSON.stringify({
    provider_txn_id: `pm_${randomUUID()}`,
    session_id: 'session-1',
    order_id: order.order_id,
    amount_vnd: amount,
    status,
    occurred_at: new Date().toISOString(),
  });
}

const sign = (body: string, secret = TEST_HMAC_SECRET) =>
  createHmac('sha256', secret).update(body).digest('hex');

function sendCallback(body: string, signature: string | undefined) {
  return fetch(`${api.url}/api/payments/callback`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(signature === undefined ? {} : { 'x-signature': signature }),
    },
    body,
  });
}

async function orderView(id: string): Promise<OrderView> {
  return (await (await fetch(`${api.url}/api/orders/${id}`)).json()) as OrderView;
}

async function available(): Promise<number> {
  const { rows } = await api.pool.query<{ available: number }>(
    'SELECT available FROM inventory WHERE product_id = $1',
    [product.id],
  );
  return rows[0]?.available ?? -1;
}

describe('POST /api/payments/callback signature (S1-05)', () => {
  it('rejects a wrong, missing or foreign signature with 401 and changes nothing', async () => {
    const order = await placeOrder();
    const body = callbackFor(order, 'succeeded');
    const cases: (string | undefined)[] = [
      undefined,
      'not-hex',
      sign(body, 'some-other-secret-0123456789abcdef'),
      sign(body.replace('succeeded', 'failed')),
    ];
    for (const signature of cases) {
      const res = await sendCallback(body, signature);
      assert.equal(res.status, 401, String(signature));
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
      assert.equal(((await res.json()) as { error: string }).error, 'invalid_signature');
    }
    assert.equal(
      await seriesValue(api.metrics, 'flashmart_payment_callbacks_total', {
        result: 'invalid_signature',
      }),
      cases.length,
    );
    assert.equal((await orderView(order.order_id)).status, 'pending_payment');
    const { rows } = await api.pool.query('SELECT 1 FROM payments WHERE order_id = $1', [
      order.order_id,
    ]);
    assert.equal(rows.length, 0);
  });

  it('rejects a signed body that is not a valid callback with 400', async () => {
    const body = JSON.stringify({ hello: 'world' });
    assert.equal((await sendCallback(body, sign(body))).status, 400);
  });
});

describe('POST /api/payments/callback processing (S1-05)', () => {
  it('marks the order paid and counts revenue for a signed success', async () => {
    const order = await placeOrder(2);
    const body = callbackFor(order, 'succeeded');
    const res = await sendCallback(body, sign(body));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { result: 'processed' });

    const view = await orderView(order.order_id);
    assert.equal(view.status, 'paid');
    assert.ok(view.paid_at);
    assert.equal(await seriesValue(api.metrics, 'flashmart_orders_paid_total'), 1);
    assert.equal(await seriesValue(api.metrics, 'flashmart_revenue_vnd_total'), order.total_vnd);
    assert.equal(await seriesValue(api.metrics, 'flashmart_payment_confirmation_seconds_count'), 1);
  });

  it('closes the order and returns its stock for a failed payment', async () => {
    const before = await available();
    const order = await placeOrder(3);
    assert.equal(await available(), before - 3);
    const body = callbackFor(order, 'failed');
    assert.equal((await sendCallback(body, sign(body))).status, 200);

    const view = await orderView(order.order_id);
    assert.equal(view.status, 'payment_failed');
    assert.equal(view.close_reason, 'payment_failed');
    assert.equal(await available(), before);
    assert.equal(
      await seriesValue(api.metrics, 'flashmart_orders_closed_total', { reason: 'payment_failed' }),
      1,
    );
  });

  it('records but does not apply a payment whose amount differs from the order', async () => {
    const order = await placeOrder();
    const body = callbackFor(order, 'succeeded', order.total_vnd - 1);
    assert.equal((await sendCallback(body, sign(body))).status, 200);
    assert.equal((await orderView(order.order_id)).status, 'pending_payment');
  });

  it('answers 404 for an unknown order', async () => {
    const body = callbackFor(
      {
        order_id: randomUUID(),
        total_vnd: 1,
        status: 'pending_payment',
        expires_at: '',
        pay_url: '',
      },
      'succeeded',
    );
    assert.equal((await sendCallback(body, sign(body))).status, 404);
  });
});

describe('idempotent callbacks (S1-06)', () => {
  const metric = async (name: string, labels: Record<string, string> = {}) =>
    (await seriesValue(api.metrics, name, labels)) ?? 0;
  const duplicates = () => metric('flashmart_payment_callbacks_total', { result: 'duplicate' });
  const txnOf = (body: string) => (JSON.parse(body) as { provider_txn_id: string }).provider_txn_id;

  async function paymentRows(providerTxnId: string): Promise<number> {
    const { rows } = await api.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM payments WHERE provider_txn_id = $1',
      [providerTxnId],
    );
    return rows[0]?.n ?? -1;
  }

  async function result(res: Response): Promise<string> {
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    return ((await res.json()) as { result: string }).result;
  }

  it('processes the same callback once; the second delivery answers 200 duplicate', async () => {
    const order = await placeOrder();
    const body = callbackFor(order, 'succeeded');
    const paidBefore = await metric('flashmart_orders_paid_total');
    const revenueBefore = await metric('flashmart_revenue_vnd_total');
    const duplicatesBefore = await duplicates();

    assert.equal(await result(await sendCallback(body, sign(body))), 'processed');
    const paidAt = (await orderView(order.order_id)).paid_at;
    assert.equal(await result(await sendCallback(body, sign(body))), 'duplicate');

    const view = await orderView(order.order_id);
    assert.equal(view.status, 'paid');
    assert.equal(view.paid_at, paidAt, 'the second delivery changed nothing');
    assert.equal(await paymentRows(txnOf(body)), 1);
    assert.equal(await metric('flashmart_orders_paid_total'), paidBefore + 1);
    assert.equal(await metric('flashmart_revenue_vnd_total'), revenueBefore + order.total_vnd);
    assert.equal(await duplicates(), duplicatesBefore + 1, 'duplicate metric increased');
  });

  it('returns the stock of a failed payment once, even when delivered twice', async () => {
    const before = await available();
    const order = await placeOrder(2);
    const body = callbackFor(order, 'failed');
    assert.equal(await result(await sendCallback(body, sign(body))), 'processed');
    assert.equal(await result(await sendCallback(body, sign(body))), 'duplicate');
    assert.equal(await available(), before, 'stock returned once, not twice');
  });

  it('keeps the first result when a later callback reuses the provider_txn_id', async () => {
    const order = await placeOrder();
    const reserved = await available();
    const success = callbackFor(order, 'succeeded');
    const failure = success.replace('"succeeded"', '"failed"');
    assert.equal(await result(await sendCallback(success, sign(success))), 'processed');
    assert.equal(await result(await sendCallback(failure, sign(failure))), 'duplicate');
    assert.equal((await orderView(order.order_id)).status, 'paid');
    assert.equal(await available(), reserved, 'the paid stock was not released');
  });

  it('processes exactly once when 20 deliveries arrive at the same time', async () => {
    const order = await placeOrder();
    const body = callbackFor(order, 'succeeded');
    const paidBefore = await metric('flashmart_orders_paid_total');
    const duplicatesBefore = await duplicates();

    const results = await Promise.all(
      Array.from({ length: 20 }, async () => result(await sendCallback(body, sign(body)))),
    );
    assert.equal(results.filter((r) => r === 'processed').length, 1, results.join(','));
    assert.equal(results.filter((r) => r === 'duplicate').length, 19);
    assert.equal(await paymentRows(txnOf(body)), 1);
    assert.equal((await orderView(order.order_id)).status, 'paid');
    assert.equal(await metric('flashmart_orders_paid_total'), paidBefore + 1);
    assert.equal(await duplicates(), duplicatesBefore + 19);
  });
});

describe('checkout through the real payment-mock (S1-05 end to end)', () => {
  let mock: PaymentMock;
  let mockServer: Server;
  let shop: TestApi;

  before(async () => {
    // payment-mock needs the api URL for callbacks and the api needs payment-mock's URL:
    // open payment-mock's port first, start the api, then attach payment-mock's handler.
    mockServer = createServer();
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const mockUrl = `http://127.0.0.1:${(mockServer.address() as AddressInfo).port}`;
    shop = await startApi({ paymentBaseUrl: mockUrl });
    mock = createPaymentMock({
      logger: createLogger({
        service: 'payment-mock',
        env: 'local',
        version: 'test',
        level: 'silent',
      }),
      appEnv: 'local',
      chaosEnabled: true,
      chaosToken: 'e2e-test-chaos-token-0123',
      secret: TEST_HMAC_SECRET,
      callbackUrl: `${shop.url}/api/payments/callback`,
      callbackDelayMs: 0,
      callbackTimeoutMs: 2_000,
      callbackMaxAttempts: 3,
      callbackBackoffBaseMs: 50,
      callbackBackoffMaxMs: 1_000,
    });
    mockServer.on('request', mock.app);
  });
  after(async () => {
    await mock.callbacks.close();
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    await shop.close();
  });

  it('order -> payment page -> pay -> signed callback -> order paid', async () => {
    const placed = (await (
      await fetch(`${shop.url}/api/orders`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customer_ref: 'e2e',
          items: [{ product_id: product.id, quantity: 1 }],
        }),
      })
    ).json()) as PlacedOrder;
    const mockUrl = `http://127.0.0.1:${(mockServer.address() as AddressInfo).port}`;

    const page = await fetch(`${mockUrl}${placed.pay_url}`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), new RegExp(placed.order_id));

    const paid = await fetch(`${mockUrl}${placed.pay_url}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'outcome=success',
      redirect: 'manual',
    });
    assert.equal(paid.status, 303);
    assert.equal(paid.headers.get('location'), `/orders/${placed.order_id}`);

    await mock.callbacks.idle();
    const view = (await (
      await fetch(`${shop.url}/api/orders/${placed.order_id}`)
    ).json()) as OrderView;
    assert.equal(view.status, 'paid');
    assert.equal(
      await seriesValue(shop.metrics, 'flashmart_payment_callbacks_total', { result: 'processed' }),
      1,
    );
  });

  it('chaos payment_duplicate_rate = 1: the order is paid once and one duplicate is counted (S1-06)', async () => {
    const count = async (result: string) =>
      (await seriesValue(shop.metrics, 'flashmart_payment_callbacks_total', { result })) ?? 0;
    const processedBefore = await count('processed');
    const duplicatesBefore = await count('duplicate');
    assert.equal(mock.chaos.update({ payment_duplicate_rate: 1 }).ok, true);
    try {
      const res = await fetch(`${shop.url}/api/orders`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customer_ref: 'e2e-dup',
          items: [{ product_id: product.id, quantity: 1 }],
        }),
      });
      assert.equal(res.status, 201);
      const placed = (await res.json()) as PlacedOrder;
      const mockUrl = `http://127.0.0.1:${(mockServer.address() as AddressInfo).port}`;
      const paid = await fetch(`${mockUrl}${placed.pay_url}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'outcome=success',
        redirect: 'manual',
      });
      assert.equal(paid.status, 303);
      await mock.callbacks.idle();

      const view = (await (
        await fetch(`${shop.url}/api/orders/${placed.order_id}`)
      ).json()) as OrderView;
      assert.equal(view.status, 'paid');
      assert.equal(await count('processed'), processedBefore + 1);
      assert.equal(await count('duplicate'), duplicatesBefore + 1);
      const { rows } = await shop.pool.query('SELECT 1 FROM payments WHERE order_id = $1', [
        placed.order_id,
      ]);
      assert.equal(rows.length, 1);
    } finally {
      mock.chaos.reset();
    }
  });
});
