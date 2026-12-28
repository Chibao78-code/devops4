import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { ProductView } from '../../src/catalog.ts';
import { FLASH_SALE, FLASH_SALE_SKU, FLASH_SALE_STOCK } from '../../src/db/seed.ts';
import type { OrderView, PlacedOrder } from '../../src/orders.ts';
import { createPool } from '../../src/db/client.ts';
import {
  memoryLogger,
  prepareDatabase,
  seriesValue,
  silentLogger,
  startApi,
  type TestApi,
} from './api.ts';
import { testDatabaseConfig } from './harness.ts';
import { startFakePayments, type FakePayments } from './fake-payments.ts';

let api: TestApi;
let gateway: FakePayments;
let flash: ProductView;
let regular: ProductView;

before(async () => {
  await prepareDatabase();
  gateway = await startFakePayments();
  api = await startApi({ paymentBaseUrl: gateway.url });
  const { products } = (await (await fetch(`${api.url}/api/public/products`)).json()) as {
    products: ProductView[];
  };
  flash = products.find((p) => p.sku === FLASH_SALE_SKU) as ProductView;
  regular = products.find((p) => p.sku === 'FM-0002') as ProductView;
});
after(async () => {
  await api.close();
  await gateway.close();
});

function order(items: { product_id: string; quantity: number }[], customerRef = randomUUID()) {
  return fetch(`${api.url}/api/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ customer_ref: customerRef, items }),
  });
}

async function stock(productId: string): Promise<{ initial: number; available: number }> {
  const { rows } = await api.pool.query<{ initial: number; available: number }>(
    'SELECT initial, available FROM inventory WHERE product_id = $1',
    [productId],
  );
  assert.ok(rows[0]);
  return rows[0];
}

describe('POST /api/orders under contention (S1-04)', () => {
  it('200 simultaneous orders for 100 units: exactly 100 succeed and stock never goes negative', async () => {
    assert.equal((await stock(flash.id)).available, FLASH_SALE_STOCK);

    const responses = await Promise.all(
      Array.from({ length: 200 }, () => order([{ product_id: flash.id, quantity: 1 }])),
    );
    const statuses = responses.map((res) => res.status);
    assert.equal(statuses.filter((s) => s === 201).length, 100, `statuses: ${statuses.join(',')}`);
    assert.equal(statuses.filter((s) => s === 409).length, 100);

    assert.deepEqual(await stock(flash.id), { initial: 100, available: 0 });
    const sold = await api.pool.query<{ units: number; orders: number }>(
      `SELECT coalesce(sum(quantity), 0)::int AS units, count(DISTINCT order_id)::int AS orders
         FROM order_items WHERE product_id = $1`,
      [flash.id],
    );
    assert.deepEqual(sold.rows[0], { units: 100, orders: 100 });

    assert.equal(await seriesValue(api.metrics, 'flashmart_orders_created_total'), 100);
    assert.equal(
      await seriesValue(api.metrics, 'flashmart_checkout_rejected_total', {
        reason: 'out_of_stock',
      }),
      100,
    );
    assert.equal(gateway.requests.length, 100, 'one payment session per created order');
    for (const res of responses) {
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
    }
  });

  it('charges the flash sale price and returns the payment link', async () => {
    const [row] = (
      await api.pool.query<{ id: string; total_vnd: number; status: string; expires_at: Date }>(
        'SELECT id, total_vnd, status, expires_at FROM orders LIMIT 1',
      )
    ).rows;
    assert.equal(row?.total_vnd, FLASH_SALE.salePriceVnd);
    assert.equal(row?.status, 'pending_payment');
    const session = gateway.requests.find((r) => r.body['order_id'] === row?.id);
    // The session closes with the order (payments spec BR-P02, A-03).
    assert.deepEqual(session?.body, {
      order_id: row?.id,
      amount_vnd: FLASH_SALE.salePriceVnd,
      return_url: `/orders/${row?.id}`,
      expires_at: row?.expires_at.toISOString(),
    });
  });

  it('reserves all items or none: a sold-out line rolls back the others', async () => {
    const before = await stock(regular.id);
    const res = await order([
      { product_id: regular.id, quantity: 2 },
      { product_id: flash.id, quantity: 1 },
    ]);
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), {
      error: 'out_of_stock',
      product_id: flash.id,
      request_id: res.headers.get('x-request-id'),
    });
    assert.deepEqual(await stock(regular.id), before);
  });
});

describe('POST /api/orders (S1-04)', () => {
  it('creates a pending order for 15 minutes and stores the request id', async () => {
    const res = await fetch(`${api.url}/api/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': 'order-req-1' },
      body: JSON.stringify({
        customer_ref: 'k6-vu-1',
        items: [{ product_id: regular.id, quantity: 3 }],
      }),
    });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    const placed = (await res.json()) as PlacedOrder;
    assert.equal(res.headers.get('location'), `/api/orders/${placed.order_id}`);
    assert.equal(placed.status, 'pending_payment');
    assert.equal(placed.total_vnd, regular.price_vnd * 3);
    assert.match(placed.pay_url, /^\/pay\//);
    const minutes = (Date.parse(placed.expires_at) - Date.now()) / 60_000;
    assert.ok(minutes > 14 && minutes <= 15, `expires in ${minutes} min`);

    const { rows } = await api.pool.query<{ request_id: string; customer_ref: string }>(
      'SELECT request_id, customer_ref FROM orders WHERE id = $1',
      [placed.order_id],
    );
    assert.deepEqual(rows[0], { request_id: 'order-req-1', customer_ref: 'k6-vu-1' });
    assert.equal(
      gateway.requests.at(-1)?.requestId,
      'order-req-1',
      'request id sent to payment-mock',
    );
  });

  it('refuses more than the flash sale per-order limit', async () => {
    const res = await order([{ product_id: flash.id, quantity: FLASH_SALE.perOrderLimit + 1 }]);
    assert.equal(res.status, 400);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body['error'], 'quantity_over_limit');
    assert.equal(body['per_order_limit'], FLASH_SALE.perOrderLimit);
  });

  it('rejects invalid orders with 400 and counts them as invalid', async () => {
    const before =
      (await seriesValue(api.metrics, 'flashmart_checkout_rejected_total', {
        reason: 'invalid',
      })) ?? 0;
    const bodies: unknown[] = [
      {},
      { customer_ref: 'a b', items: [{ product_id: regular.id, quantity: 1 }] },
      { customer_ref: 'x', items: [] },
      { customer_ref: 'x', items: [{ product_id: regular.id, quantity: 0 }] },
      { customer_ref: 'x', items: [{ product_id: 'not-a-uuid', quantity: 1 }] },
      {
        customer_ref: 'x',
        items: [
          { product_id: regular.id, quantity: 1 },
          { product_id: regular.id, quantity: 1 },
        ],
      },
    ];
    for (const body of bodies) {
      const res = await fetch(`${api.url}/api/orders`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(((await res.json()) as { error: string }).error, 'invalid_order');
    }
    const unknown = await order([{ product_id: randomUUID(), quantity: 1 }]);
    assert.equal(unknown.status, 400);
    assert.equal(((await unknown.json()) as { error: string }).error, 'unknown_product');
    assert.equal(
      await seriesValue(api.metrics, 'flashmart_checkout_rejected_total', { reason: 'invalid' }),
      before + bodies.length + 1,
    );
  });

  it('counts a body it cannot read as an invalid checkout and logs checkout.rejected (BUG-004)', async () => {
    const log = memoryLogger();
    const shop = await startApi({ paymentBaseUrl: gateway.url, logger: log.logger });
    try {
      const cases: [string, number, string][] = [
        ['{"customer_ref":', 400, 'invalid_json'],
        // Above the 16 KiB limit of the route.
        [
          JSON.stringify({ customer_ref: 'x'.repeat(17 * 1024), items: [] }),
          413,
          'payload_too_large',
        ],
      ];
      for (const [body, status, error] of cases) {
        const res = await fetch(`${shop.url}/api/orders`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-request-id': `unreadable-${status}` },
          body,
        });
        assert.equal(res.status, status, error);
        assert.equal(res.headers.get('cache-control'), 'private, no-store');
        assert.deepEqual(await res.json(), { error, request_id: `unreadable-${status}` });
      }
      assert.equal(
        await seriesValue(shop.metrics, 'flashmart_checkout_rejected_total', { reason: 'invalid' }),
        cases.length,
      );
      assert.deepEqual(
        log
          .events('checkout.rejected')
          .map((line) => [line['level'], line['reason'], line['code'], line['request_id']]),
        [
          ['info', 'invalid', 'invalid_json', 'unreadable-400'],
          ['info', 'invalid', 'payload_too_large', 'unreadable-413'],
        ],
      );
    } finally {
      await shop.close();
    }
  });
});

describe('GET /api/orders/:id (S1-04)', () => {
  it('returns the order with its items, never cached', async () => {
    const placed = (await (
      await order([{ product_id: regular.id, quantity: 1 }])
    ).json()) as PlacedOrder;
    const res = await fetch(`${api.url}/api/orders/${placed.order_id}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    const view = (await res.json()) as OrderView;
    assert.equal(view.status, 'pending_payment');
    assert.deepEqual(view.items, [
      {
        product_id: regular.id,
        sku: regular.sku,
        name: regular.name,
        quantity: 1,
        unit_price_vnd: regular.price_vnd,
      },
    ]);
  });

  it('answers 404 with private, no-store for an unknown order', async () => {
    const res = await fetch(`${api.url}/api/orders/${randomUUID()}`);
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
  });
});

describe('when the payment gateway fails (version 1 behaviour, see GD-2)', () => {
  it('answers 502 with the order id and keeps the order pending', async () => {
    gateway.mode = 'error';
    try {
      const res = await order([{ product_id: regular.id, quantity: 1 }]);
      assert.equal(res.status, 502);
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
      const body = (await res.json()) as { error: string; order_id: string };
      assert.equal(body.error, 'payment_provider_error');
      const { rows } = await api.pool.query<{ status: string }>(
        'SELECT status FROM orders WHERE id = $1',
        [body.order_id],
      );
      assert.equal(rows[0]?.status, 'pending_payment');
    } finally {
      gateway.mode = 'ok';
    }
  });

  it('answers 504 when the gateway is slower than PAYMENT_TIMEOUT_MS', async () => {
    const slowApi = await startApi({ paymentBaseUrl: gateway.url, paymentTimeoutMs: 100 });
    gateway.mode = 'slow';
    gateway.delayMs = 400;
    try {
      const res = await fetch(`${slowApi.url}/api/orders`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          customer_ref: 'slow',
          items: [{ product_id: regular.id, quantity: 1 }],
        }),
      });
      assert.equal(res.status, 504);
      assert.equal(((await res.json()) as { error: string }).error, 'payment_provider_timeout');
      assert.equal(
        await seriesValue(slowApi.metrics, 'flashmart_http_client_request_duration_seconds_count', {
          target: 'payment-mock',
          operation: 'create_session',
          outcome: 'timeout',
        }),
        1,
      );
    } finally {
      gateway.mode = 'ok';
      await new Promise((resolve) => setTimeout(resolve, gateway.delayMs));
      await slowApi.close();
    }
  });
});

describe('when the database pool stays full (D80, AUD-tl-02)', () => {
  it('answers 503 database_busy with Retry-After, never 500, and the stock stays right', async () => {
    const log = memoryLogger();
    // One connection and a 100 ms acquire timeout: enough to open that connection (warmed up below, so the
    // test measures a full pool, not a slow first connect), far too short for a burst of 100 orders.
    const busyPool = createPool(
      { ...testDatabaseConfig(), DB_POOL_MAX: 1 },
      silentLogger,
      'flashmart-api-test',
      { acquireTimeoutMs: 100 },
    );
    const busy = await startApi({
      paymentBaseUrl: gateway.url,
      logger: log.logger,
      pool: busyPool,
    });
    try {
      await busyPool.query('SELECT 1');
      const before = await stock(regular.id);
      const responses = await Promise.all(
        Array.from({ length: 100 }, () =>
          fetch(`${busy.url}/api/orders`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              customer_ref: randomUUID(),
              items: [{ product_id: regular.id, quantity: 1 }],
            }),
          }),
        ),
      );
      const statuses = responses.map((res) => res.status);
      assert.ok(statuses.includes(503), `statuses: ${statuses.join(',')}`);
      assert.ok(!statuses.includes(500), `statuses: ${statuses.join(',')}`);
      const refused = responses.find((res) => res.status === 503);
      assert.equal(refused?.headers.get('retry-after'), '1');
      assert.equal(refused?.headers.get('cache-control'), 'private, no-store');
      assert.equal(((await refused?.json()) as { error?: string }).error, 'database_busy');

      const created = statuses.filter((s) => s === 201).length;
      assert.equal((await stock(regular.id)).available, before.available - created);
      assert.ok(log.events('db.pool_exhausted').length > 0, 'logs db.pool_exhausted');
      // No stack trace per refused request: the access line of a 5xx is the only error-level line.
      assert.equal(log.lines().filter((line) => line['msg'] === 'request failed').length, 0);
    } finally {
      await busy.close();
      await busyPool.end();
    }
  });
});
