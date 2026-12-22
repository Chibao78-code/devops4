// GD-1 action item (plan 8.2, fix/gd1-redis-stock-gate): the Redis stock pre-check turns away the
// orders that come after the stock is gone, before any transaction, while PostgreSQL still decides
// every order it lets through (src/stock-gate.ts).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { ProductView } from '../../src/catalog.ts';
import { FLASH_SALE_SKU, FLASH_SALE_STOCK } from '../../src/db/seed.ts';
import { STOCK_GATE_PREFIX } from '../../src/stock-gate.ts';
import { clearTestRedis, prepareDatabase, seriesValue, startApi, type TestApi } from './api.ts';
import { startFakePayments, type FakePayments } from './fake-payments.ts';

const rateLimits = { ordersPerIp: 1_000_000 };

let gateway: FakePayments;
let gated: TestApi;
let flash: ProductView;
let regular: ProductView;

before(async () => {
  await prepareDatabase();
  gateway = await startFakePayments();
  gated = await startApi({
    paymentBaseUrl: gateway.url,
    rateLimits,
    stockGate: { ttlSeconds: 30 },
  });
  const { products } = (await (await fetch(`${gated.url}/api/public/products`)).json()) as {
    products: ProductView[];
  };
  flash = products.find((p) => p.sku === FLASH_SALE_SKU) as ProductView;
  regular = products.find((p) => p.sku === 'FM-0002') as ProductView;
});
after(async () => {
  await gated.close();
  await gateway.close();
});
beforeEach(async () => {
  await gated.pool.query('TRUNCATE payments, order_items, orders');
  await gated.pool.query('UPDATE inventory SET available = initial');
  await clearTestRedis(gated.redis);
});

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

async function available(api: TestApi, productId: string): Promise<number> {
  const { rows } = await api.pool.query<{ available: number }>(
    'SELECT available FROM inventory WHERE product_id = $1',
    [productId],
  );
  return rows[0]?.available ?? Number.NaN;
}

const decisions = async (api: TestApi, result: string) =>
  (await seriesValue(api.metrics, 'flashmart_stock_gate_decisions_total', { result })) ?? 0;
const reserveQueries = async (api: TestApi) =>
  (await seriesValue(api.metrics, 'flashmart_db_query_duration_seconds_count', {
    query: 'reserve_stock',
  })) ?? 0;

describe('Redis stock gate (STOCK_GATE_ENABLED=true)', () => {
  it('200 orders for 100 units: 100 sold, the other 100 turned away without a transaction', async () => {
    const before = {
      pass: await decisions(gated, 'pass'),
      reject: await decisions(gated, 'reject'),
      reserve: await reserveQueries(gated),
    };
    const responses = await Promise.all(Array.from({ length: 200 }, () => order(gated, flash.id)));
    const statuses = responses.map((res) => res.status);
    assert.equal(statuses.filter((s) => s === 201).length, FLASH_SALE_STOCK);
    assert.equal(statuses.filter((s) => s === 409).length, 200 - FLASH_SALE_STOCK);
    assert.equal(await available(gated, flash.id), 0, 'the database sold exactly the stock');

    assert.equal((await decisions(gated, 'pass')) - before.pass, FLASH_SALE_STOCK);
    assert.equal((await decisions(gated, 'reject')) - before.reject, 200 - FLASH_SALE_STOCK);
    assert.equal(
      (await reserveQueries(gated)) - before.reserve,
      FLASH_SALE_STOCK,
      'only the orders the gate let through reached the inventory row',
    );
    assert.equal(await gated.redis.get(STOCK_GATE_PREFIX + flash.id), '0');
  });

  it('gives the units back when the database refuses: PostgreSQL stays the source of truth', async () => {
    // The gate believes 5 units are left; the database has none.
    await gated.pool.query('UPDATE inventory SET available = 0 WHERE product_id = $1', [
      regular.id,
    ]);
    await gated.redis.set(STOCK_GATE_PREFIX + regular.id, 5, 'EX', 30);
    const res = await order(gated, regular.id);
    assert.equal(res.status, 409);
    assert.equal(await gated.redis.get(STOCK_GATE_PREFIX + regular.id), '5', 'released');
  });

  it('seeds a missing count from inventory.available, with the TTL', async () => {
    await gated.pool.query('UPDATE inventory SET available = 2 WHERE product_id = $1', [
      regular.id,
    ]);
    assert.equal((await order(gated, regular.id)).status, 201);
    assert.equal(await gated.redis.get(STOCK_GATE_PREFIX + regular.id), '1');
    const ttl = await gated.redis.ttl(STOCK_GATE_PREFIX + regular.id);
    assert.ok(ttl > 0 && ttl <= 30, `ttl ${ttl}`);
    assert.equal((await order(gated, regular.id)).status, 201);
    assert.equal((await order(gated, regular.id)).status, 409);
  });

  it('lets the database answer an unknown product (400, not 409)', async () => {
    const res = await order(gated, randomUUID());
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { error: string }).error, 'unknown_product');
  });
});

describe('Redis stock gate failing or off', () => {
  it('fails open when Redis is down: the database decides', async () => {
    const down = await startApi({
      paymentBaseUrl: gateway.url,
      rateLimits,
      stockGate: { ttlSeconds: 30 },
      redisUrl: 'redis://127.0.0.1:1/15',
    });
    try {
      assert.equal((await order(down, regular.id)).status, 201);
      assert.equal(await decisions(down, 'error'), 1);
    } finally {
      await down.close();
    }
  });

  it('is off by default: no gate key, every decision counter at 0', async () => {
    const plain = await startApi({ paymentBaseUrl: gateway.url, rateLimits });
    try {
      assert.equal((await order(plain, regular.id)).status, 201);
      assert.deepEqual(await plain.redis.keys(`${STOCK_GATE_PREFIX}*`), []);
      for (const result of ['pass', 'reject', 'bypass', 'error']) {
        assert.equal(await decisions(plain, result), 0, result);
      }
    } finally {
      await plain.close();
    }
  });
});
