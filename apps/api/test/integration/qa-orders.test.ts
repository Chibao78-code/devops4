// QA suite for S1-04 (checkout and stock reservation): docs/qa/test-cases-sprint-1.md, TC-S1-04-*,
// with TC-S1-01-03, TC-S1-01-14 and TC-S1-01-15 (request id, logs and metric labels of the api).
// Runs against flashmart_test and Redis database 15 like the other integration tests.
// Since S1-08 every order also counts against two fixed-window rate limits (BR-A22, BR-A23): 10 per
// customer_ref and 1,200 per client IP per minute. The api of this suite runs with those production
// numbers. Bursts give every order its own customer_ref and send each burst from its own client IP
// (X-Forwarded-For through the trusted loopback proxy, as Caddy sends it, BR-A20) with that IP's
// counter emptied first, so a burst of 200 stays under both limits whatever ran before it. The
// "rate limit inside a burst" cases then show the 429 inside the same kind of burst.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { ProductView } from '../../src/catalog.ts';
import { FLASH_SALE, FLASH_SALE_SKU } from '../../src/db/seed.ts';
import type { PlacedOrder } from '../../src/orders.ts';
import { rateLimitKey } from '../../src/rate-limit.ts';
import { DEFAULT_RATE_LIMITS, prepareDatabase, seriesValue } from './api.ts';
import { startFakePayments, type FakePayments } from './fake-payments.ts';
import { startQaApi, labelProblems, seriesCount, type QaApi } from './qa-support.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REGULAR_STOCK = 5_000;

let api: QaApi;
let gateway: FakePayments;
let list: ProductView[];
let flash: ProductView;
let productA: ProductView;
let productB: ProductView;

const bySku = (sku: string): ProductView => {
  const product = list.find((p) => p.sku === sku);
  assert.ok(product, sku);
  return product;
};

before(async () => {
  await prepareDatabase();
  gateway = await startFakePayments();
  api = await startQaApi({ paymentBaseUrl: gateway.url });
  const res = await fetch(`${api.url}/api/public/products`);
  list = ((await res.json()) as { products: ProductView[] }).products;
  flash = bySku(FLASH_SALE_SKU);
  productA = bySku('FM-0002');
  productB = bySku('FM-0003');
});
after(async () => {
  await api.close();
  await gateway.close();
});

type Item = { product_id: string; quantity: number };

function post(items: Item[], customerRef: string, headers: Record<string, string> = {}) {
  return postTo(api, items, customerRef, headers);
}

function postTo(
  target: QaApi,
  items: Item[],
  customerRef: string,
  headers: Record<string, string> = {},
) {
  return fetch(`${target.url}/api/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ customer_ref: customerRef, items }),
  });
}

/**
 * Headers that make the order come from client IP `ip` (TEST-NET addresses only), with the per-IP
 * counter of that IP emptied first, so a burst starts a window of its own.
 */
async function fromFreshIp(target: QaApi, ip: string): Promise<Record<string, string>> {
  await target.redis.del(rateLimitKey.ordersIp(ip));
  return { 'x-forwarded-for': ip };
}

function postRaw(body: string, contentType = 'application/json') {
  return fetch(`${api.url}/api/orders`, {
    method: 'POST',
    headers: { 'content-type': contentType },
    body,
  });
}

async function counter(name: string, labels: Record<string, string> = {}): Promise<number> {
  return (await seriesValue(api.metrics, name, labels)) ?? 0;
}

async function setStock(productId: string, units: number): Promise<void> {
  await api.pool.query('UPDATE inventory SET initial = $2, available = $2 WHERE product_id = $1', [
    productId,
    units,
  ]);
}

async function stock(productId: string): Promise<{ initial: number; available: number }> {
  const { rows } = await api.pool.query<{ initial: number; available: number }>(
    'SELECT initial, available FROM inventory WHERE product_id = $1',
    [productId],
  );
  assert.ok(rows[0], productId);
  return rows[0];
}

/** Units of `productId` held by live orders whose customer_ref starts with `prefix`. */
async function soldUnits(productId: string, prefix: string): Promise<number> {
  const { rows } = await api.pool.query<{ units: number }>(
    `SELECT coalesce(sum(oi.quantity), 0)::int AS units
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE oi.product_id = $1 AND o.customer_ref LIKE $2 || '%'
        AND o.status IN ('pending_payment', 'paid')`,
    [productId, prefix],
  );
  return rows[0]?.units ?? -1;
}

function tally(statuses: number[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const status of statuses) counts[String(status)] = (counts[String(status)] ?? 0) + 1;
  return counts;
}

describe('stock under contention (S1-04)', () => {
  it('TC-S1-04-01 200 concurrent orders for 100 units, three rounds in a row: 100 win, 100 get 409, no 5xx, stock never negative', async () => {
    // Production rate limits; each of the 200 orders has its own customer_ref (1 of 10 allowed) and
    // each round comes from its own client IP (200 of 1,200 allowed), so no order may get a 429.
    assert.ok(200 <= DEFAULT_RATE_LIMITS.ordersPerIp, 'a round fits in the per-IP limit');
    for (const round of [1, 2, 3]) {
      await setStock(flash.id, 100);
      const createdBefore = await counter('flashmart_orders_created_total');
      const soldOutBefore = await counter('flashmart_checkout_rejected_total', {
        reason: 'out_of_stock',
      });
      const prefix = `qa-r${round}-`;
      const ip = await fromFreshIp(api, `198.51.100.${round}`);

      const responses = await Promise.all(
        Array.from({ length: 200 }, (_, i) =>
          post([{ product_id: flash.id, quantity: 1 }], `${prefix}${i}`, ip),
        ),
      );
      const statuses = responses.map((res) => res.status);
      for (const res of responses) {
        assert.equal(res.headers.get('cache-control'), 'private, no-store');
        await res.text();
      }

      assert.deepEqual(tally(statuses), { '201': 100, '409': 100 }, `round ${round}`);
      assert.deepEqual(await stock(flash.id), { initial: 100, available: 0 }, `round ${round}`);
      assert.equal(await soldUnits(flash.id, prefix), 100, `round ${round}: initial - available`);
      assert.equal(await counter('flashmart_orders_created_total'), createdBefore + 100);
      assert.equal(
        await counter('flashmart_checkout_rejected_total', { reason: 'out_of_stock' }),
        soldOutBefore + 100,
      );
    }
  });

  it('TC-S1-04-02 negative control: the read-then-write reservation of the GD-3 bug no longer oversells (CHECK constraint)', async () => {
    // Not the api code: the version 1 game-day bug (architecture.md section 8), run on the same
    // database with the same pool size. Before the GD-3 action item it oversold (sold > 100,
    // available < 0); with CHECK (available >= 0) the decrements past zero fail with 23514.
    await setStock(flash.id, 100);
    const naiveReserve = async (): Promise<boolean> => {
      const client = await api.pool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query<{ available: number }>(
          'SELECT available FROM inventory WHERE product_id = $1',
          [flash.id],
        );
        if ((rows[0]?.available ?? 0) < 1) {
          await client.query('ROLLBACK');
          return false;
        }
        await client.query('SELECT pg_sleep(0.002)');
        await client.query('UPDATE inventory SET available = available - 1 WHERE product_id = $1', [
          flash.id,
        ]);
        await client.query('COMMIT');
        return true;
      } catch (err) {
        await client.query('ROLLBACK');
        if ((err as { code?: string }).code === '23514') return false;
        throw err;
      } finally {
        client.release();
      }
    };
    try {
      const outcomes = await Promise.all(Array.from({ length: 200 }, naiveReserve));
      const sold = outcomes.filter(Boolean).length;
      const { available } = await stock(flash.id);
      assert.deepEqual(
        { sold, available },
        { sold: 100, available: 0 },
        'the constraint stops the oversell',
      );
    } finally {
      await setStock(flash.id, 100);
    }
  });

  it('TC-S1-04-05 120 concurrent two-item orders listing the items in opposite order: no deadlock, all or nothing', async () => {
    // checkout locks inventory rows in product_id order; the scarce product is the one locked second,
    // so the orders that lose must roll back the unit they already took of the first product.
    const [first = '', second = ''] = [productA.id, productB.id].sort((a, b) => a.localeCompare(b));
    await setStock(first, 50);
    await setStock(second, 30);
    try {
      // Production limits again: 120 customer_refs, one order each, from one fresh client IP.
      const ip = await fromFreshIp(api, '198.51.100.10');
      const lineFirst = { product_id: first, quantity: 1 };
      const lineSecond = { product_id: second, quantity: 1 };
      const responses = await Promise.all(
        Array.from({ length: 120 }, (_, i) =>
          post(i % 2 === 0 ? [lineFirst, lineSecond] : [lineSecond, lineFirst], `qa-lock-${i}`, ip),
        ),
      );
      const bodies = await Promise.all(
        responses.map(async (res) => (await res.json()) as Record<string, unknown>),
      );
      assert.deepEqual(tally(responses.map((res) => res.status)), { '201': 30, '409': 90 });
      for (const [i, res] of responses.entries()) {
        if (res.status === 409) assert.equal(bodies[i]?.['product_id'], second);
      }
      assert.deepEqual(await stock(first), { initial: 50, available: 20 });
      assert.deepEqual(await stock(second), { initial: 30, available: 0 });

      const { rows } = await api.pool.query<{ items: number; units: number }>(
        `SELECT count(*)::int AS items, sum(oi.quantity)::int AS units
           FROM orders o JOIN order_items oi ON oi.order_id = o.id
          WHERE o.customer_ref LIKE 'qa-lock-%'
          GROUP BY o.id`,
      );
      assert.equal(rows.length, 30, 'one order per 201');
      assert.ok(
        rows.every((row) => row.items === 2 && row.units === 2),
        'every order holds both lines',
      );
    } finally {
      await setStock(first, REGULAR_STOCK);
      await setStock(second, REGULAR_STOCK);
    }
  });
});

describe('rate limit inside a checkout burst (S1-04 with S1-08 BR-A22, BR-A23, BR-A25)', () => {
  type Sent = { ref: string; hot: boolean };

  /** Checks one 429 of a burst against BR-A25 and returns its Retry-After. */
  function assertRateLimited(res: Response, body: Record<string, unknown>, limit: string): number {
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    const retryAfter = Number(res.headers.get('retry-after'));
    assert.ok(
      Number.isInteger(retryAfter) &&
        retryAfter >= 1 &&
        retryAfter <= DEFAULT_RATE_LIMITS.windowSeconds,
      `Retry-After ${res.headers.get('retry-after')}`,
    );
    assert.deepEqual(body, {
      error: 'rate_limited',
      limit,
      retry_after_seconds: retryAfter,
      request_id: res.headers.get('x-request-id'),
    });
    return retryAfter;
  }

  it('TC-S1-04-10 production limits: one customer_ref sending 50 of 200 concurrent orders gets exactly 10 through and 40 × 429, stock never negative', async () => {
    // 150 buyers order once each while one customer_ref fires 50 orders at the same moment, all from
    // one fresh client IP (200 of 1,200). The customer counter is one atomic MULTI per order, so
    // exactly 10 of the 50 reach the stock transaction: 160 orders compete for 100 units.
    await setStock(flash.id, 100);
    const limitedBefore = await counter('flashmart_checkout_rejected_total', {
      reason: 'rate_limited',
    });
    const createdBefore = await counter('flashmart_orders_created_total');
    const sessionsBefore = gateway.requests.length;
    const hot = `qa-hot-${randomUUID()}`;
    const prefix = 'qa-burst-';
    const sent: Sent[] = [
      ...Array.from({ length: 150 }, (_, i) => ({ ref: `${prefix}${i}`, hot: false })),
      ...Array.from({ length: 50 }, () => ({ ref: hot, hot: true })),
    ].sort(() => Math.random() - 0.5);
    const ip = await fromFreshIp(api, '198.51.100.30');

    const responses = await Promise.all(
      sent.map((s) => post([{ product_id: flash.id, quantity: 1 }], s.ref, ip)),
    );
    const bodies = await Promise.all(
      responses.map(async (res) => (await res.json()) as Record<string, unknown>),
    );

    assert.deepEqual(tally(responses.map((res) => res.status)), {
      '201': 100,
      '409': 60,
      '429': 40,
    });
    for (const [i, res] of responses.entries()) {
      if (res.status !== 429) continue;
      assert.ok(sent[i]?.hot, 'only the customer over its limit gets 429');
      assertRateLimited(res, bodies[i] ?? {}, 'customer');
    }
    const hotStatuses = responses.filter((_res, i) => sent[i]?.hot).map((res) => res.status);
    assert.equal(hotStatuses.filter((status) => status !== 429).length, 10, 'exactly 10 admitted');

    // Nothing was reserved, stored or sent to the gateway for a 429.
    assert.deepEqual(await stock(flash.id), { initial: 100, available: 0 });
    const { rows } = await api.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM orders WHERE customer_ref = $1',
      [hot],
    );
    const hotWins = hotStatuses.filter((status) => status === 201).length;
    assert.equal(rows[0]?.n, hotWins, 'one order row per 201 of the hot customer');
    assert.equal((await soldUnits(flash.id, prefix)) + hotWins, 100);
    assert.equal(await counter('flashmart_orders_created_total'), createdBefore + 100);
    assert.equal(
      await counter('flashmart_checkout_rejected_total', { reason: 'rate_limited' }),
      limitedBefore + 40,
    );
    assert.equal(gateway.requests.length - sessionsBefore, 100, 'payment sessions for 201 only');
    const pttl = await api.redis.pttl(rateLimitKey.orders(hot));
    assert.ok(pttl > 0 && pttl <= DEFAULT_RATE_LIMITS.windowSeconds * 1_000, `PTTL ${pttl}`);
  });

  it('TC-S1-04-11 test-scoped limit of 120 orders per IP: 200 concurrent buyers from one IP, exactly 120 reach the stock, 80 × 429 limit=ip', async () => {
    // A second api on the same database and Redis with RATE_LIMIT_ORDERS_PER_IP=120 for this test
    // only (the customer limit stays 10): 200 different customer_refs, one order each, one client IP.
    const scoped = await startQaApi({
      paymentBaseUrl: gateway.url,
      rateLimits: { ordersPerIp: 120 },
    });
    try {
      await setStock(flash.id, 100);
      const ip = await fromFreshIp(scoped, '198.51.100.31');
      const run = randomUUID().slice(0, 8);
      const responses = await Promise.all(
        Array.from({ length: 200 }, (_, i) =>
          postTo(scoped, [{ product_id: flash.id, quantity: 1 }], `qa-ip-${run}-${i}`, ip),
        ),
      );
      const bodies = await Promise.all(
        responses.map(async (res) => (await res.json()) as Record<string, unknown>),
      );
      assert.deepEqual(tally(responses.map((res) => res.status)), {
        '201': 100,
        '409': 20,
        '429': 80,
      });
      for (const [i, res] of responses.entries()) {
        if (res.status === 429) assertRateLimited(res, bodies[i] ?? {}, 'ip');
      }
      assert.deepEqual(await stock(flash.id), { initial: 100, available: 0 });
      assert.equal(await scoped.redis.get(rateLimitKey.ordersIp('198.51.100.31')), '200');
    } finally {
      await scoped.close();
    }
  });
});

describe('TC-S1-04-07 flash sale price and per-order limit', () => {
  before(() => setStock(flash.id, 100));

  it('charges the sale price for exactly the per-order limit', async () => {
    const res = await post(
      [{ product_id: flash.id, quantity: FLASH_SALE.perOrderLimit }],
      'qa-fs-limit',
    );
    assert.equal(res.status, 201);
    const placed = (await res.json()) as PlacedOrder;
    assert.equal(placed.total_vnd, FLASH_SALE.perOrderLimit * FLASH_SALE.salePriceVnd);
    const { rows } = await api.pool.query<{ quantity: number; unit_price_vnd: number }>(
      'SELECT quantity, unit_price_vnd FROM order_items WHERE order_id = $1',
      [placed.order_id],
    );
    assert.deepEqual(rows, [
      { quantity: FLASH_SALE.perOrderLimit, unit_price_vnd: FLASH_SALE.salePriceVnd },
    ]);
    assert.equal((await stock(flash.id)).available, 100 - FLASH_SALE.perOrderLimit);
  });

  it('refuses the limit + 1 with 400 quantity_over_limit, reserves nothing and calls no gateway', async () => {
    const before = await stock(flash.id);
    const invalid = await counter('flashmart_checkout_rejected_total', { reason: 'invalid' });
    const sessions = gateway.requests.length;
    const res = await post(
      [{ product_id: flash.id, quantity: FLASH_SALE.perOrderLimit + 1 }],
      'qa-fs-over',
    );
    assert.equal(res.status, 400);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await res.json(), {
      error: 'quantity_over_limit',
      product_id: flash.id,
      per_order_limit: FLASH_SALE.perOrderLimit,
      request_id: res.headers.get('x-request-id'),
    });
    assert.deepEqual(await stock(flash.id), before);
    assert.equal(
      await counter('flashmart_checkout_rejected_total', { reason: 'invalid' }),
      invalid + 1,
    );
    assert.equal(gateway.requests.length, sessions);
  });

  it('prices a mixed order line by line: sale price for the sale product, list price for the other', async () => {
    const res = await post(
      [
        { product_id: productA.id, quantity: 2 },
        { product_id: flash.id, quantity: 1 },
      ],
      'qa-fs-mixed',
    );
    assert.equal(res.status, 201);
    const placed = (await res.json()) as PlacedOrder;
    assert.equal(placed.total_vnd, FLASH_SALE.salePriceVnd + 2 * productA.price_vnd);
    const session = gateway.requests.find((r) => r.body['order_id'] === placed.order_id);
    assert.equal(
      session?.body['amount_vnd'],
      placed.total_vnd,
      'the gateway is asked for the total',
    );
  });

  it('uses the list price and no per-order limit before the sale starts and after it ends', async () => {
    const { rows } = await api.pool.query<{ starts_at: Date; ends_at: Date }>(
      'SELECT starts_at, ends_at FROM flash_sales WHERE product_id = $1',
      [flash.id],
    );
    const window = rows[0];
    assert.ok(window);
    const move = (startsAt: string, endsAt: string) =>
      api.pool.query(
        `UPDATE flash_sales SET starts_at = now() + $2::interval, ends_at = now() + $3::interval
          WHERE product_id = $1`,
        [flash.id, startsAt, endsAt],
      );
    try {
      for (const [label, startsAt, endsAt] of [
        ['ended', '-2 days', '-1 second'],
        ['not started', '1 hour', '2 hours'],
      ] as const) {
        await move(startsAt, endsAt);
        const res = await post(
          [{ product_id: flash.id, quantity: 3 }],
          `qa-fs-${label.replace(' ', '-')}`,
        );
        assert.equal(res.status, 201, label);
        const placed = (await res.json()) as PlacedOrder;
        assert.equal(placed.total_vnd, 3 * flash.price_vnd, label);
      }
    } finally {
      await api.pool.query(
        'UPDATE flash_sales SET starts_at = $2, ends_at = $3 WHERE product_id = $1',
        [flash.id, window.starts_at, window.ends_at],
      );
    }
  });
});

describe('TC-S1-04-03 request_id from the request to the order, the gateway call and the logs', () => {
  it('keeps a safe incoming x-request-id end to end', async () => {
    const res = await post([{ product_id: productA.id, quantity: 1 }], 'qa-rid-1', {
      'x-request-id': 'qa-rid-0001',
    });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('x-request-id'), 'qa-rid-0001');
    const placed = (await res.json()) as PlacedOrder;

    const { rows } = await api.pool.query<{ request_id: string }>(
      'SELECT request_id FROM orders WHERE id = $1',
      [placed.order_id],
    );
    assert.equal(rows[0]?.request_id, 'qa-rid-0001');
    const session = gateway.requests.find((r) => r.body['order_id'] === placed.order_id);
    assert.equal(session?.requestId, 'qa-rid-0001', 'sent to payment-mock');

    const lines = api.logs.lines().filter((line) => line['request_id'] === 'qa-rid-0001');
    const created = lines.find((line) => line['event'] === 'order.created');
    assert.equal(created?.['order_id'], placed.order_id);
    const access = lines.filter((line) => line['msg'] === 'request completed');
    assert.equal(access.length, 1, 'one access log line per request');
    assert.deepEqual(
      { ...(access[0]?.['http'] as Record<string, unknown>), duration_ms: 0 },
      { method: 'POST', route: '/api/orders', status_code: 201, duration_ms: 0 },
    );
  });

  it('TC-S1-01-03 replaces an unsafe x-request-id with one UUID used everywhere', async () => {
    const unsafe = 'qa unsafe <script>';
    const res = await post([{ product_id: productA.id, quantity: 1 }], 'qa-rid-2', {
      'x-request-id': unsafe,
    });
    assert.equal(res.status, 201);
    const id = res.headers.get('x-request-id') ?? '';
    assert.match(id, UUID);
    const placed = (await res.json()) as PlacedOrder;
    const { rows } = await api.pool.query<{ request_id: string }>(
      'SELECT request_id FROM orders WHERE id = $1',
      [placed.order_id],
    );
    assert.equal(rows[0]?.request_id, id);
    assert.equal(
      gateway.requests.find((r) => r.body['order_id'] === placed.order_id)?.requestId,
      id,
    );
    assert.ok(
      api.logs
        .lines()
        .some((line) => line['request_id'] === id && line['event'] === 'order.created'),
    );
    assert.ok(!api.logs.text().includes(unsafe), 'the unsafe value never reaches the log');
  });

  it('puts the request id of the response header in every error body', async () => {
    await setStock(productB.id, 0);
    try {
      const responses = [
        await post([{ product_id: productB.id, quantity: 1 }], 'qa-rid-3'),
        await post([{ product_id: productA.id, quantity: 0 }], 'qa-rid-4'),
        await fetch(`${api.url}/api/orders/00000000-0000-4000-8000-000000000000`),
      ];
      assert.deepEqual(
        responses.map((res) => res.status),
        [409, 400, 404],
      );
      for (const res of responses) {
        const body = (await res.json()) as Record<string, unknown>;
        assert.equal(body['request_id'], res.headers.get('x-request-id'));
        assert.equal(res.headers.get('cache-control'), 'private, no-store');
      }
    } finally {
      await setStock(productB.id, REGULAR_STOCK);
    }
  });

  it('TC-S1-01-14 never writes the order body or personal data to the log', async () => {
    const res = await fetch(`${api.url}/api/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customer_ref: 'qa-body-marker-7f3a',
        items: [{ product_id: productA.id, quantity: 1 }],
        note: 'qa+marker-7f3a@example.com',
        phone: '0900111222',
      }),
    });
    assert.equal(res.status, 201);
    const text = api.logs.text();
    for (const marker of ['qa-body-marker-7f3a', 'qa+marker-7f3a@example.com', '0900111222']) {
      assert.ok(!text.includes(marker), `${marker} reached the log`);
    }
  });
});

describe('TC-S1-04-06 request validation at the HTTP boundary', () => {
  it('answers 4xx with private, no-store and calls no gateway for every refused body', async () => {
    const regular = list.filter((p) => p.sku !== FLASH_SALE_SKU);
    const items = (n: number) =>
      regular.slice(0, n).map((p) => ({ product_id: p.id, quantity: 1 }));
    const json = (body: unknown) => JSON.stringify(body);
    const cases: [
      label: string,
      body: string,
      contentType: string,
      status: number,
      error: string,
    ][] = [
      ['malformed JSON', '{"customer_ref":', 'application/json', 400, 'invalid_json'],
      [
        '17 KB body',
        json({ customer_ref: 'x', pad: 'y'.repeat(17_000) }),
        'application/json',
        413,
        'payload_too_large',
      ],
      [
        'text/plain',
        json({ customer_ref: 'x', items: items(1) }),
        'text/plain',
        400,
        'invalid_order',
      ],
      [
        'SQL-like customer_ref',
        json({ customer_ref: "' OR 1=1 --", items: items(1) }),
        'application/json',
        400,
        'invalid_order',
      ],
      [
        'quantity as a string',
        json({ customer_ref: 'x', items: [{ product_id: productA.id, quantity: '2' }] }),
        'application/json',
        400,
        'invalid_order',
      ],
      [
        'quantity 11',
        json({ customer_ref: 'x', items: [{ product_id: productA.id, quantity: 11 }] }),
        'application/json',
        400,
        'invalid_order',
      ],
      [
        '11 lines',
        json({ customer_ref: 'x', items: items(11) }),
        'application/json',
        400,
        'invalid_order',
      ],
      [
        'customer_ref of 65 characters',
        json({ customer_ref: 'x'.repeat(65), items: items(1) }),
        'application/json',
        400,
        'invalid_order',
      ],
    ];
    const sessions = gateway.requests.length;
    for (const [label, body, contentType, status, error] of cases) {
      const res = await postRaw(body, contentType);
      assert.equal(res.status, status, label);
      assert.equal(res.headers.get('cache-control'), 'private, no-store', label);
      const answer = (await res.json()) as Record<string, unknown>;
      assert.equal(answer['error'], error, label);
      assert.equal(answer['request_id'], res.headers.get('x-request-id'), label);
    }
    assert.equal(gateway.requests.length, sessions, 'no payment session for a refused order');
  });

  it('accepts the upper bounds: 10 lines, quantity 10, and an upper-case product id', async () => {
    const regular = list.filter((p) => p.sku !== FLASH_SALE_SKU);
    const ten = regular.slice(0, 10).map((p) => ({ product_id: p.id, quantity: 1 }));
    const res10 = await post(ten, 'qa-bounds-lines');
    assert.equal(res10.status, 201);
    const total = regular.slice(0, 10).reduce((sum, p) => sum + p.price_vnd, 0);
    assert.equal(((await res10.json()) as PlacedOrder).total_vnd, total);

    const resQty = await post([{ product_id: productA.id, quantity: 10 }], 'qa-bounds-qty');
    assert.equal(resQty.status, 201);
    assert.equal(((await resQty.json()) as PlacedOrder).total_vnd, 10 * productA.price_vnd);

    const resUpper = await post(
      [{ product_id: productA.id.toUpperCase(), quantity: 1 }],
      'qa-bounds-upper',
    );
    assert.equal(resUpper.status, 201);
    const placed = (await resUpper.json()) as PlacedOrder;
    const { rows } = await api.pool.query<{ product_id: string }>(
      'SELECT product_id FROM order_items WHERE order_id = $1',
      [placed.order_id],
    );
    assert.deepEqual(rows, [{ product_id: productA.id }]);
  });

  it('BUG-004 counts and logs malformed and oversized checkout bodies as rejected checkouts (reason invalid)', async () => {
    // On 2b8d046 the counter rose by 0 for these two (8 !== 10 in this test); fixed by e024aad.
    const invalid = await counter('flashmart_checkout_rejected_total', { reason: 'invalid' });
    const logged = () =>
      api.logs
        .lines()
        .filter((line) => line['event'] === 'checkout.rejected' && line['reason'] === 'invalid');
    const loggedBefore = logged().length;
    const malformed = await postRaw('{"customer_ref":');
    const oversized = await postRaw(JSON.stringify({ pad: 'y'.repeat(17_000) }));
    assert.equal(malformed.status, 400);
    assert.equal(oversized.status, 413);
    assert.equal(((await malformed.json()) as Record<string, unknown>)['error'], 'invalid_json');
    assert.equal(
      ((await oversized.json()) as Record<string, unknown>)['error'],
      'payload_too_large',
    );
    assert.equal(
      await counter('flashmart_checkout_rejected_total', { reason: 'invalid' }),
      invalid + 2,
    );
    assert.deepEqual(
      logged()
        .slice(loggedBefore)
        .map((line) => line['code']),
      ['invalid_json', 'payload_too_large'],
    );
  });
});

// Last, so the registry holds the series of every request above: ids in paths, unsafe request ids,
// refused bodies, payment sessions and order-expiry jobs.
describe('TC-S1-01-15 metric labels of the api after the whole suite (architecture.md section 7.1)', () => {
  it('has no id, e-mail, URL or query string in any label, and route labels are templates', async () => {
    const id = flash.id;
    await fetch(`${api.url}/api/public/products/${id}?utm_source=qa%40example.com`);
    await fetch(`${api.url}/api/orders/${id}`);
    await fetch(`${api.url}/api/khong-ton-tai/${id}`);
    const exposition = await api.metrics.registry.metrics();
    // Negative control: the helper does report a forbidden label name and an id as a value.
    assert.equal(
      labelProblems(`flashmart_x{order_id="a"} 1\nflashmart_y{sku="${id}"} 1\n`).length,
      2,
    );
    assert.deepEqual(labelProblems(exposition), []);
    const routes = new Set(
      [
        ...exposition.matchAll(
          /^http_server_request_duration_seconds_count\{[^}]*route="([^"]*)"/gm,
        ),
      ].map((match) => match[1]),
    );
    assert.deepEqual(
      [...routes].filter(
        (route) =>
          ![
            '/api/orders',
            '/api/orders/:id',
            '/api/public/products',
            '/api/public/products/:id',
            'unmatched',
          ].includes(route ?? ''),
      ),
      [],
      'every route label is a route template',
    );
    assert.ok(routes.has('/api/public/products/:id') && routes.has('unmatched'));
    // One series per method, route and status: the hundreds of orders above add no series of their own.
    assert.ok(seriesCount(exposition, 'http_server_request_duration_seconds_count') < 20);
  });
});
