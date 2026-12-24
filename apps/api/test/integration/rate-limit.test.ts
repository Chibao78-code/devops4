// Order rate limits and Redis failures against PostgreSQL and Redis database 15
// (docs/specs/S1-08-admin-rate-limit-audit.md BR-A20 to BR-A27, BR-A52, BR-A53; TL D12, D17).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AdminProductUpdate, FlashSaleCreated } from '../../src/admin-products.ts';
import { rateLimitKey } from '../../src/rate-limit.ts';
import {
  adminRequest,
  adminToken,
  closedRedisUrl,
  productRow,
  seedAdmin,
  sleep,
  type ProductRow,
} from './admin-helpers.ts';
import {
  clearTestRedis,
  memoryLogger,
  prepareDatabase,
  seriesValue,
  startApi,
  type StartOptions,
  type TestApi,
} from './api.ts';
import { startFakePayments, type FakePayments } from './fake-payments.ts';

let gateway: FakePayments;
let product: ProductRow;
const running: TestApi[] = [];

before(async () => {
  await prepareDatabase();
  gateway = await startFakePayments();
});
after(async () => {
  for (const api of running.splice(0)) await api.close();
  await gateway.close();
});

async function shop(options: StartOptions): Promise<TestApi> {
  const api = await startApi({ paymentBaseUrl: gateway.url, ...options });
  running.push(api);
  return api;
}

beforeEach(async () => {
  for (const api of running.splice(0)) await api.close();
  gateway.requests.length = 0;
});

function order(api: TestApi, customerRef: string, headers: Record<string, string> = {}) {
  return fetch(`${api.url}/api/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({
      customer_ref: customerRef,
      items: [{ product_id: product.id, quantity: 1 }],
    }),
  });
}

async function ordersOf(api: TestApi, customerRef: string): Promise<number> {
  const { rows } = await api.pool.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM orders WHERE customer_ref = $1',
    [customerRef],
  );
  return rows[0]?.n ?? -1;
}

const ORDER_WINDOW_SECONDS = 5;

describe('rate limit per customer_ref (BR-A22, BR-A23, BR-A25; AC-S1-08-12)', () => {
  it('answers 429 to the 4th order of a customer within the window and reserves nothing', async () => {
    const log = memoryLogger();
    const api = await shop({
      logger: log.logger,
      // Long enough for three orders on a busy machine; a 2 s window could end before the 4th (AUD-tl-01).
      rateLimits: { ordersPerCustomer: 3, ordersPerIp: 100, windowSeconds: ORDER_WINDOW_SECONDS },
    });
    await clearTestRedis(api.redis);
    product = await productRow(api.pool, 'FM-0020');
    const customer = `ac-12-${randomUUID()}`;

    for (let i = 0; i < 3; i += 1) assert.equal((await order(api, customer)).status, 201);
    const stockBefore = (await productRow(api.pool, 'FM-0020')).available;
    const sessionsBefore = gateway.requests.length;

    const refused = await order(api, customer);
    assert.equal(refused.status, 429);
    assert.equal(refused.headers.get('cache-control'), 'private, no-store');
    const retryAfter = Number(refused.headers.get('retry-after'));
    assert.ok(retryAfter >= 1 && retryAfter <= ORDER_WINDOW_SECONDS, `Retry-After ${retryAfter}`);
    assert.deepEqual(await refused.json(), {
      error: 'rate_limited',
      limit: 'customer',
      retry_after_seconds: retryAfter,
      request_id: refused.headers.get('x-request-id'),
    });
    assert.equal(await ordersOf(api, customer), 3, 'no 4th order');
    assert.equal((await productRow(api.pool, 'FM-0020')).available, stockBefore);
    assert.equal(gateway.requests.length, sessionsBefore, 'payment-mock got no 4th request');
    assert.equal(
      await seriesValue(api.metrics, 'flashmart_checkout_rejected_total', {
        reason: 'rate_limited',
      }),
      1,
    );
    assert.equal(
      await seriesValue(api.metrics, 'http_server_request_duration_seconds_count', {
        route: '/api/orders',
        status_code: '429',
      }),
      1,
    );
    const pttl = await api.redis.pttl(rateLimitKey.orders(customer));
    assert.ok(pttl > 0 && pttl <= ORDER_WINDOW_SECONDS * 1_000, `PTTL ${pttl}`);
    const [rejected] = log.events('checkout.rejected');
    assert.deepEqual(
      [rejected?.['reason'], rejected?.['code'], rejected?.['limit'], rejected?.['retry_after_s']],
      ['rate_limited', 'rate_limited', 'customer', retryAfter],
    );
    assert.ok(!JSON.stringify(log.lines()).includes(customer), 'no customer_ref in the log');

    // Another customer is not affected, and the customer gets a new window later.
    assert.equal((await order(api, `ac-12-other-${randomUUID()}`)).status, 201);
    await sleep(pttl + 100);
    assert.equal((await order(api, customer)).status, 201);
  });

  it('does not count bodies that fail validation (400 invalid_order)', async () => {
    const api = await shop({ rateLimits: { ordersPerCustomer: 2, windowSeconds: 60 } });
    await clearTestRedis(api.redis);
    product = await productRow(api.pool, 'FM-0020');
    const customer = `invalid-${randomUUID()}`;
    for (let i = 0; i < 3; i += 1) {
      const res = await fetch(`${api.url}/api/orders`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ customer_ref: customer, items: [] }),
      });
      assert.equal(res.status, 400);
    }
    assert.equal(await api.redis.exists(rateLimitKey.orders(customer)), 0);
    assert.equal((await order(api, customer)).status, 201);
    assert.equal((await order(api, customer)).status, 201);
    assert.equal((await order(api, customer)).status, 429);
  });
});

describe('rate limit per client IP and forged headers (BR-A20, BR-A21; AC-S1-08-13)', () => {
  const limits = { ordersPerCustomer: 100, ordersPerIp: 5, windowSeconds: 60 };
  const random = () => `198.51.100.${Math.floor(Math.random() * 250) + 1}`;

  it('(a) ignores X-Forwarded-For from a peer that is not a trusted proxy', async () => {
    const api = await shop({ rateLimits: limits, trustedProxyCidrs: '192.0.2.1/32' });
    await clearTestRedis(api.redis);
    product = await productRow(api.pool, 'FM-0021');
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const res = await order(api, `ac-13a-${i}`, { 'x-forwarded-for': random() });
      statuses.push(res.status);
      if (i === 5) assert.equal(((await res.json()) as { limit: string }).limit, 'ip');
    }
    assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429]);
    assert.equal(await api.redis.exists(rateLimitKey.ordersIp('127.0.0.1')), 1);
  });

  it('(b) behind the trusted proxy (loopback), counts per X-Forwarded-For address', async () => {
    const api = await shop({ rateLimits: limits });
    await clearTestRedis(api.redis);
    product = await productRow(api.pool, 'FM-0021');
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      statuses.push(
        (await order(api, `ac-13b-${i}`, { 'x-forwarded-for': '198.51.100.7' })).status,
      );
    }
    assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429]);
    assert.equal(
      (await order(api, 'ac-13b-other', { 'x-forwarded-for': '198.51.100.8' })).status,
      201,
    );
    assert.equal(await api.redis.get(rateLimitKey.ordersIp('198.51.100.7')), '6');
    assert.equal(await api.redis.exists(rateLimitKey.ordersIp('127.0.0.1')), 0);
  });

  it('(c) with CLIENT_IP_HEADER=cloudfront-viewer-address, a changing X-Forwarded-For does not help', async () => {
    const api = await shop({ rateLimits: limits, clientIpHeader: 'cloudfront-viewer-address' });
    await clearTestRedis(api.redis);
    product = await productRow(api.pool, 'FM-0021');
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const res = await order(api, `ac-13c-${i}`, {
        'cloudfront-viewer-address': '203.0.113.9:4431',
        'x-forwarded-for': random(),
      });
      statuses.push(res.status);
    }
    assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429]);
    assert.equal(await api.redis.get(rateLimitKey.ordersIp('203.0.113.9')), '6');
  });
});

describe('when Redis is down (BR-A26, BR-A52, BR-A53; AC-S1-08-14, AC-S1-08-15)', () => {
  let redisUrl: string;

  before(async () => {
    redisUrl = await closedRedisUrl();
  });

  it('lets orders and logins through, logs ratelimit.error and counts it per limiter', async () => {
    const log = memoryLogger();
    const api = await shop({ redisUrl, logger: log.logger });
    product = await productRow(api.pool, 'FM-0022');
    await seedAdmin(api.pool);

    const res = await order(api, `redis-down-${randomUUID()}`);
    assert.equal(res.status, 201);
    assert.equal((await productRow(api.pool, 'FM-0022')).available, product.available - 1);
    await adminToken(api);

    for (const limiter of ['orders', 'admin_login']) {
      assert.equal(
        await seriesValue(api.metrics, 'flashmart_ratelimit_errors_total', { limiter }),
        1,
        limiter,
      );
    }
    const errors = log.events('ratelimit.error');
    assert.deepEqual(
      errors.map((line) => [line['level'], line['limiter']]),
      [
        ['warn', 'orders'],
        ['warn', 'admin_login'],
      ],
    );
    // The time Redis added to each request: the MULTI blocks together, well under 600 ms.
    const spent = await seriesValue(api.metrics, 'flashmart_redis_command_duration_seconds_sum', {
      command: 'ratelimit',
    });
    assert.ok(spent !== undefined && spent < 0.6, `ratelimit took ${spent} s`);
  });

  it('saves a price change and answers enqueue_failed when neither DEL nor the job reach Redis', async () => {
    const log = memoryLogger();
    const api = await shop({ redisUrl, logger: log.logger });
    const target = await productRow(api.pool, 'FM-0023');
    await seedAdmin(api.pool);
    const token = await adminToken(api);

    const res = await adminRequest(api, 'PATCH', `/api/admin/products/${target.id}`, {
      token,
      body: { price_vnd: target.price_vnd - 10_000 },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as AdminProductUpdate;
    assert.equal(body.cdn_invalidation, 'enqueue_failed');
    assert.equal((await productRow(api.pool, 'FM-0023')).price_vnd, target.price_vnd - 10_000);
    assert.equal(
      await seriesValue(api.metrics, 'flashmart_queue_enqueue_failures_total', {
        queue: 'cdn-invalidation',
      }),
      1,
    );
    const [cacheFailed] = log.events('cache.invalidate_failed');
    assert.equal(cacheFailed?.['level'], 'warn');
    assert.equal(cacheFailed?.['cache'], 'product');
    assert.equal(cacheFailed?.['product_id'], target.id);
    const [enqueueFailed] = log.events('job.enqueue_failed');
    assert.equal(enqueueFailed?.['level'], 'error');
    assert.equal(enqueueFailed?.['queue'], 'cdn-invalidation');
    assert.equal(enqueueFailed?.['product_id'], target.id);
    const [audit] = log.events('admin.product.updated');
    assert.equal(audit?.['cdn_invalidation'], 'enqueue_failed');
  });

  it('saves a flash sale and answers 201 enqueue_failed when none of its three jobs reach Redis', async () => {
    const log = memoryLogger();
    const api = await shop({ redisUrl, logger: log.logger });
    const target = await productRow(api.pool, 'FM-0024');
    await seedAdmin(api.pool);
    const token = await adminToken(api);

    const res = await adminRequest(api, 'POST', '/api/admin/flash-sales', {
      token,
      body: {
        product_id: target.id,
        sale_price_vnd: Math.floor(target.price_vnd / 2),
        starts_at: new Date(Date.now() + 60_000).toISOString(),
        ends_at: new Date(Date.now() + 3_600_000).toISOString(),
        per_order_limit: 1,
      },
    });
    assert.equal(res.status, 201);
    const sale = (await res.json()) as FlashSaleCreated;
    assert.equal(sale.cdn_invalidation, 'enqueue_failed');
    const { rows } = await api.pool.query('SELECT 1 FROM flash_sales WHERE id = $1', [sale.id]);
    assert.equal(rows.length, 1);
    assert.equal(
      await seriesValue(api.metrics, 'flashmart_queue_enqueue_failures_total', {
        queue: 'cdn-invalidation',
      }),
      3,
    );
    const failed = log.events('job.enqueue_failed');
    assert.deepEqual(
      failed.map((line) => [line['level'], line['queue'], line['product_id']]),
      Array.from({ length: 3 }, () => ['error', 'cdn-invalidation', target.id]),
    );
    assert.equal(log.events('cache.invalidate_failed').length, 1);
    const [audit] = log.events('admin.flash_sale.created');
    assert.equal(audit?.['cdn_invalidation'], 'enqueue_failed');
  });
});
