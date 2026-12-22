// Chaos switches of the api (architecture.md section 8, src/chaos.ts) through the real internal
// endpoint: each switch does what the table says when chaos is enabled, and nothing at all when
// CHAOS_ENABLED is false or APP_ENV is production. GD-3 (oversell) is also checked against the
// InventoryOversold condition in apps/worker/test/integration/chaos-oversell.test.ts.
import { CACHEABLE_ERROR_CACHE_CONTROL } from '@flashmart/telemetry';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { ProductView } from '../../src/catalog.ts';
import { API_FAULTS } from '../../src/chaos.ts';
import { FLASH_SALE_SKU, FLASH_SALE_STOCK } from '../../src/db/seed.ts';
import {
  FIXTURE_CHAOS_TOKEN,
  memoryLogger,
  prepareDatabase,
  seriesValue,
  startApi,
  type MemoryLogger,
  type TestApi,
} from './api.ts';
import { startFakePayments, type FakePayments } from './fake-payments.ts';

const MB = 1024 * 1024;
// Every order of this file comes from 127.0.0.1: the per-IP limit must not get in the way.
const rateLimits = { ordersPerIp: 1_000_000 };

let gateway: FakePayments;
let on: TestApi;
let onLog: MemoryLogger;
let off: TestApi;
let production: TestApi;
let flash: ProductView;

before(async () => {
  await prepareDatabase();
  gateway = await startFakePayments();
  onLog = memoryLogger();
  on = await startApi({
    chaos: { enabled: true },
    logger: onLog.logger,
    paymentBaseUrl: gateway.url,
    rateLimits,
  });
  off = await startApi({ chaos: { enabled: false }, paymentBaseUrl: gateway.url, rateLimits });
  production = await startApi({
    chaos: { enabled: true, appEnv: 'production' },
    paymentBaseUrl: gateway.url,
    rateLimits,
  });
  const { products } = (await (await fetch(`${on.url}/api/public/products`)).json()) as {
    products: ProductView[];
  };
  flash = products.find((p) => p.sku === FLASH_SALE_SKU) as ProductView;
});
after(async () => {
  for (const api of [on, off, production]) {
    await setFaults(api, Object.fromEntries(Object.keys(API_FAULTS).map((name) => [name, 0])));
    await api.close();
  }
  await gateway.close();
});

function setFaults(api: TestApi, faults: Record<string, number>, token = FIXTURE_CHAOS_TOKEN) {
  return fetch(`${api.internalUrl}/internal/chaos`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(faults),
  });
}

function order(api: TestApi, productId: string) {
  return fetch(`${api.url}/api/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      customer_ref: randomUUID(),
      items: [{ product_id: productId, quantity: 1 }],
    }),
  });
}

async function resetOrders(api: TestApi): Promise<void> {
  await api.pool.query('TRUNCATE payments, order_items, orders');
  await api.pool.query('UPDATE inventory SET available = initial');
}

async function waitUntil(what: string, check: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('/internal/chaos of the api', () => {
  it('lists the five switches of architecture.md section 8 with the token only', async () => {
    const res = await fetch(`${on.internalUrl}/internal/chaos`, {
      headers: { authorization: `Bearer ${FIXTURE_CHAOS_TOKEN}` },
    });
    assert.equal(res.status, 200);
    const { faults } = (await res.json()) as { faults: Record<string, { value: number }> };
    assert.deepEqual(Object.keys(faults).sort(), [
      'cache_errors',
      'db_conn_leak',
      'memory_leak_mb_per_min',
      'oversell',
      'redis_quota_after',
    ]);
    assert.equal((await fetch(`${on.internalUrl}/internal/chaos`)).status, 401);
    assert.equal((await setFaults(on, { oversell: 1 }, 'wrong-token-wrong-token')).status, 401);
  });

  it('does not exist when CHAOS_ENABLED is false or APP_ENV is production', async () => {
    for (const api of [off, production]) {
      assert.equal((await setFaults(api, { oversell: 1, cache_errors: 1 })).status, 404);
      assert.equal(api.apiChaos.enabled, false);
    }
  });

  it('logs chaos.toggled and sets flashmart_chaos_fault_enabled on every change', async () => {
    assert.equal((await setFaults(on, { redis_quota_after: 1_000_000 })).status, 200);
    const gauge = () =>
      seriesValue(on.metrics, 'flashmart_chaos_fault_enabled', { fault: 'redis_quota_after' });
    assert.equal(await gauge(), 1);
    assert.equal((await setFaults(on, { redis_quota_after: 0 })).status, 200);
    assert.equal(await gauge(), 0);
    const toggled = onLog.events('chaos.toggled').filter((l) => l['fault'] === 'redis_quota_after');
    assert.deepEqual(
      toggled.map((l) => [l['previous'], l['value']]),
      [
        [0, 1_000_000],
        [1_000_000, 0],
      ],
    );
  });
});

describe('chaos switch cache_errors', () => {
  // POST /api/orders answers 502 when the payment gateway is down (closed port 1).
  it('makes 5xx answers cacheable when on, and only them', async () => {
    const broken = await startApi({ chaos: { enabled: true }, rateLimits });
    try {
      const failing = () => order(broken, flash.id);
      const before = await failing();
      assert.equal(before.status, 502);
      assert.equal(before.headers.get('cache-control'), 'private, no-store');

      assert.equal((await setFaults(broken, { cache_errors: 1 })).status, 200);
      const during = await failing();
      assert.equal(during.status, 502);
      assert.equal(during.headers.get('cache-control'), CACHEABLE_ERROR_CACHE_CONTROL);
      const notFound = await fetch(`${broken.url}/api/public/products/${randomUUID()}`);
      assert.equal(notFound.status, 404);
      assert.equal(notFound.headers.get('cache-control'), 'no-store', '4xx keep their policy');

      assert.equal((await setFaults(broken, { cache_errors: 0 })).status, 200);
      assert.equal((await failing()).headers.get('cache-control'), 'private, no-store');
    } finally {
      await broken.close();
      await resetOrders(on);
    }
  });

  it('is inert when chaos is disabled', async () => {
    const broken = await startApi({ chaos: { enabled: false }, rateLimits });
    try {
      assert.equal((await setFaults(broken, { cache_errors: 1 })).status, 404);
      const res = await order(broken, flash.id);
      assert.equal(res.status, 502);
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
    } finally {
      await broken.close();
      await resetOrders(on);
    }
  });
});

describe('chaos switch db_conn_leak', () => {
  it('keeps one pool connection per request until it is switched off', async () => {
    assert.equal((await setFaults(on, { db_conn_leak: 1 })).status, 200);
    for (let i = 0; i < 3; i += 1) {
      assert.equal((await fetch(`${on.url}/api/public/products`)).status, 200);
    }
    await waitUntil('3 leaked connections', () => on.apiChaos.leakedConnections === 3);
    assert.ok(on.pool.totalCount >= 3);

    assert.equal((await setFaults(on, { db_conn_leak: 0 })).status, 200);
    assert.equal((await fetch(`${on.url}/api/public/products`)).status, 200);
    assert.equal(on.apiChaos.leakedConnections, 0, 'the next request gives them back');
    assert.equal(onLog.events('chaos.connections_released').at(-1)?.['count'], 3);
  });

  it('is inert when chaos is disabled', async () => {
    await setFaults(off, { db_conn_leak: 1 });
    for (let i = 0; i < 3; i += 1) await fetch(`${off.url}/api/public/products`);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(off.apiChaos.leakedConnections, 0);
    assert.equal(off.pool.totalCount - off.pool.idleCount, 0, 'every connection is back');
  });
});

describe('chaos switch memory_leak_mb_per_min', () => {
  it('keeps the configured MB per minute and frees it once off', async () => {
    assert.equal((await setFaults(on, { memory_leak_mb_per_min: 2 })).status, 200);
    on.apiChaos.leakMemory(30_000);
    assert.equal(on.apiChaos.leakMemory(30_000), 2 * MB, 'one minute at 2 MB/min');
    assert.equal((await setFaults(on, { memory_leak_mb_per_min: 0 })).status, 200);
    assert.equal(on.apiChaos.leakMemory(1_000), 0);
  });

  it('is inert when chaos is disabled', async () => {
    await setFaults(off, { memory_leak_mb_per_min: 2 });
    assert.equal(off.apiChaos.leakMemory(60_000), 0);
  });
});

describe('chaos switch redis_quota_after', () => {
  it('answers like a provider over quota after N commands; the catalog falls back to PostgreSQL', async () => {
    assert.equal((await setFaults(on, { redis_quota_after: 2 })).status, 200);
    assert.equal(await on.redis.ping(), 'PONG');
    assert.equal(await on.redis.ping(), 'PONG');
    await assert.rejects(on.redis.ping(), /max requests limit exceeded/);
    const errorsBefore =
      (await seriesValue(on.metrics, 'flashmart_cache_requests_total', { result: 'error' })) ?? 0;
    const res = await fetch(`${on.url}/api/public/products/${flash.id}`);
    assert.equal(res.status, 200, 'the database is the source of truth');
    assert.equal(
      await seriesValue(on.metrics, 'flashmart_cache_requests_total', { result: 'error' }),
      errorsBefore + 1,
    );

    assert.equal((await setFaults(on, { redis_quota_after: 0 })).status, 200);
    assert.equal(await on.redis.ping(), 'PONG');
  });

  it('is inert when chaos is disabled', async () => {
    await setFaults(off, { redis_quota_after: 1 });
    for (let i = 0; i < 5; i += 1) assert.equal(await off.redis.ping(), 'PONG');
  });
});

describe('chaos switch oversell (local stand-in of the GD-3 image)', () => {
  async function race(
    api: TestApi,
    statuses: number[] = [],
  ): Promise<{ created: number; available: number; sold: number }> {
    await resetOrders(api);
    const responses = await Promise.all(Array.from({ length: 200 }, () => order(api, flash.id)));
    statuses.push(...responses.map((res) => res.status));
    const created = responses.filter((res) => res.status === 201).length;
    // The same numbers as the worker's business-metrics query (flashmart_inventory_oversold_units).
    const { rows } = await api.pool.query<{ available: number; initial: number; sold: number }>(
      `SELECT i.available, i.initial,
              COALESCE(SUM(oi.quantity) FILTER (WHERE o.status IN ('pending_payment', 'paid')), 0)::int AS sold
         FROM inventory AS i
         LEFT JOIN order_items AS oi ON oi.product_id = i.product_id
         LEFT JOIN orders AS o ON o.id = oi.order_id
        WHERE i.product_id = $1
        GROUP BY i.available, i.initial`,
      [flash.id],
    );
    assert.ok(rows[0]);
    return { created, available: rows[0].available, sold: rows[0].sold };
  }

  // GD-3 action item (fix/gd3-stock-check-constraint): the same bad release no longer oversells.
  it('cannot oversell with CHECK (available >= 0): 200 orders for 100 units sell exactly 100', async () => {
    assert.equal((await setFaults(on, { oversell: 1 })).status, 200);
    const statuses: number[] = [];
    const result = await race(on, statuses);
    assert.deepEqual(result, { created: FLASH_SALE_STOCK, available: 0, sold: FLASH_SALE_STOCK });
    assert.deepEqual(
      [...new Set(statuses)].sort(),
      [201, 409],
      'refused orders get 409, never 5xx',
    );
    assert.ok(
      onLog.events('stock.check_violation').length > 0,
      'the read-check-decrement path ran into the constraint',
    );

    assert.equal((await setFaults(on, { oversell: 0 })).status, 200);
    const fixed = await race(on);
    assert.deepEqual(fixed, { created: FLASH_SALE_STOCK, available: 0, sold: FLASH_SALE_STOCK });
  });

  it('is inert when chaos is disabled', async () => {
    assert.equal((await setFaults(off, { oversell: 1 })).status, 404);
    const result = await race(off);
    assert.deepEqual(result, { created: FLASH_SALE_STOCK, available: 0, sold: FLASH_SALE_STOCK });
  });
});

describe('game day images (CHAOS_VARIANT, chaos-image.yml)', () => {
  // The oversell tests above sold the flash sale stock.
  before(() => resetOrders(on));

  async function scrape(api: TestApi): Promise<string> {
    return (await fetch(`${api.internalUrl}/metrics`)).text();
  }

  it('oversell starts with the switch on, logged and exported, and can be turned off', async () => {
    const log = memoryLogger();
    const api = await startApi({
      chaos: { enabled: true, variant: 'oversell' },
      logger: log.logger,
      rateLimits,
    });
    try {
      assert.equal(api.apiChaos.oversell(), true);
      assert.deepEqual(
        log.events('chaos.toggled').map((l) => [l['fault'], l['value']]),
        [['oversell', 1]],
      );
      assert.match(await scrape(api), /^flashmart_chaos_fault_enabled\{fault="oversell"\} 1$/m);
      assert.equal((await setFaults(api, { oversell: 0 })).status, 200);
      assert.equal(api.apiChaos.oversell(), false);
    } finally {
      await api.close();
    }
  });

  it('cardinality adds user_id = customer_ref to http_server_request_duration_seconds', async () => {
    const api = await startApi({
      chaos: { enabled: true, variant: 'cardinality' },
      paymentBaseUrl: gateway.url,
      rateLimits,
    });
    try {
      const refs = ['gd5-ref-a', 'gd5-ref-b', 'gd5-ref-c'];
      for (const ref of refs) {
        const res = await fetch(`${api.url}/api/orders`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            customer_ref: ref,
            items: [{ product_id: flash.id, quantity: 1 }],
          }),
        });
        assert.equal(res.status, 201);
      }
      const text = await scrape(api);
      for (const ref of refs) {
        assert.match(
          text,
          new RegExp(
            `^http_server_request_duration_seconds_count\\{.*user_id="${ref}".*\\} 1$`,
            'm',
          ),
        );
      }
      // One more label set per customer: 3 customers, 3 times the series of the route.
      const series = text.match(
        /^http_server_request_duration_seconds_bucket\{.*route="\/api\/orders".*$/gm,
      );
      assert.equal(series?.length, refs.length * 12);
      assert.match(
        await scrape(api),
        /^flashmart_chaos_fault_enabled\{fault="http_user_id_label"\} 1$/m,
      );
    } finally {
      await api.close();
      await resetOrders(on);
    }
  });

  it('a variant is inert when chaos is disabled or APP_ENV is production', async () => {
    for (const chaos of [
      { enabled: false, variant: 'cardinality' as const },
      { enabled: true, appEnv: 'production' as const, variant: 'cardinality' as const },
      { enabled: false, variant: 'oversell' as const },
    ]) {
      const api = await startApi({ chaos, paymentBaseUrl: gateway.url, rateLimits });
      try {
        assert.equal(api.apiChaos.oversell(), false);
        assert.equal((await order(api, flash.id)).status, 201);
        const text = await scrape(api);
        assert.doesNotMatch(text, /user_id=/);
        assert.doesNotMatch(text, /^flashmart_chaos_fault_enabled\{[^}]*\} 1$/m);
      } finally {
        await api.close();
      }
    }
    await resetOrders(on);
  });
});
