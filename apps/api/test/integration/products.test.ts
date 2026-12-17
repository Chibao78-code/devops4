import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { PRODUCT_CACHE_TTL_SECONDS, productCacheKey, type ProductView } from '../../src/catalog.ts';
import { createPool } from '../../src/db/client.ts';
import { FLASH_SALE, FLASH_SALE_SKU } from '../../src/db/seed.ts';
import {
  clearTestRedis,
  prepareDatabase,
  seriesValue,
  silentLogger,
  startApi,
  type TestApi,
} from './api.ts';
import { testDatabaseConfig } from './harness.ts';

let api: TestApi;
let list: ProductView[];
const bySku = (sku: string): ProductView => {
  const product = list.find((p) => p.sku === sku);
  assert.ok(product, sku);
  return product;
};

before(async () => {
  await prepareDatabase();
  api = await startApi();
  await clearTestRedis(api.redis);
  const res = await fetch(`${api.url}/api/public/products`);
  list = ((await res.json()) as { products: ProductView[] }).products;
});
after(() => api.close());

const cacheHits = (result: string) =>
  seriesValue(api.metrics, 'flashmart_cache_requests_total', { cache: 'product', result });

describe('GET /api/public/products (S1-03)', () => {
  it('lists the 50 seeded products with stock and the running flash sale', () => {
    assert.equal(list.length, 50);
    const flash = bySku(FLASH_SALE_SKU);
    assert.equal(flash.available, 100);
    assert.equal(flash.flash_sale?.sale_price_vnd, FLASH_SALE.salePriceVnd);
    assert.equal(flash.flash_sale?.per_order_limit, FLASH_SALE.perOrderLimit);
    assert.ok(Date.parse(flash.flash_sale?.starts_at ?? '') <= Date.now());
    assert.equal(bySku('FM-0002').flash_sale, null);
  });
});

describe('GET /api/public/products/:id (S1-03)', () => {
  it('reads PostgreSQL on a miss and caches the product in Redis for 60 seconds', async () => {
    const product = bySku('FM-0003');
    const misses = (await cacheHits('miss')) ?? 0;

    const res = await fetch(`${api.url}/api/public/products/${product.id}`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), product);
    assert.equal(await cacheHits('miss'), misses + 1);

    const ttl = await api.redis.ttl(productCacheKey(product.id));
    assert.ok(ttl > 0 && ttl <= PRODUCT_CACHE_TTL_SECONDS, `ttl ${ttl}`);
    const cached = JSON.parse(
      (await api.redis.get(productCacheKey(product.id))) ?? '{}',
    ) as unknown;
    assert.deepEqual(cached, product);
  });

  it('serves the cached copy until the key is deleted (cache-aside)', async () => {
    const product = bySku('FM-0004');
    const url = `${api.url}/api/public/products/${product.id}`;
    await fetch(url);
    await api.pool.query('UPDATE products SET name = $1 WHERE id = $2', ['Renamed', product.id]);
    try {
      const hits = (await cacheHits('hit')) ?? 0;
      const stale = (await (await fetch(url)).json()) as ProductView;
      assert.equal(stale.name, product.name, 'a hit returns the cached value');
      assert.equal(await cacheHits('hit'), hits + 1);

      await api.redis.del(productCacheKey(product.id));
      const fresh = (await (await fetch(url)).json()) as ProductView;
      assert.equal(fresh.name, 'Renamed');
    } finally {
      await api.pool.query('UPDATE products SET name = $1 WHERE id = $2', [
        product.name,
        product.id,
      ]);
    }
  });

  it('answers 404 for unknown and malformed ids without caching anything', async () => {
    const unknown = randomUUID();
    assert.equal((await fetch(`${api.url}/api/public/products/${unknown}`)).status, 404);
    assert.equal((await fetch(`${api.url}/api/public/products/not-a-uuid`)).status, 404);
    assert.equal(await api.redis.exists(productCacheKey(unknown)), 0);
  });

  it('records query and Redis command durations by fixed names', async () => {
    assert.ok(
      ((await seriesValue(api.metrics, 'flashmart_db_query_duration_seconds_count', {
        query: 'get_product',
      })) ?? 0) > 0,
    );
    assert.ok(
      ((await seriesValue(api.metrics, 'flashmart_redis_command_duration_seconds_count', {
        command: 'get',
      })) ?? 0) > 0,
    );
    const text = await api.metrics.registry.metrics();
    assert.match(text, /flashmart_db_pool_connections\{state="total"\} \d+/);
    assert.doesNotMatch(text, /product:[0-9a-f-]{36}/, 'no key or id in any label');
  });
});

describe('Cache-Control per route (architecture.md section 6)', () => {
  it('sets the policy of each route, no-store on errors, and no cookies', async () => {
    const flash = bySku(FLASH_SALE_SKU);
    const cases: [path: string, status: number, cacheControl: string][] = [
      ['/api/public/products', 200, 'public, s-maxage=30'],
      [`/api/public/products/${flash.id}`, 200, 'public, s-maxage=600'],
      [`/api/public/products/${randomUUID()}`, 404, 'no-store'],
      ['/api/public/products/not-a-uuid', 404, 'no-store'],
      ['/api/no-such-route', 404, 'no-store'],
    ];
    for (const [path, status, cacheControl] of cases) {
      const res = await fetch(`${api.url}${path}`, { headers: { 'x-request-id': 'headers-test' } });
      assert.equal(res.status, status, path);
      assert.equal(res.headers.get('cache-control'), cacheControl, path);
      assert.equal(res.headers.get('set-cookie'), null, path);
      assert.equal(res.headers.get('x-request-id'), 'headers-test', path);
      assert.equal(res.headers.get('x-powered-by'), null, path);
    }
  });
});

describe('when Redis is down', () => {
  it('reads the product from PostgreSQL and counts a cache error', async () => {
    const down = await startApi({ redisUrl: 'redis://127.0.0.1:6390/15' });
    try {
      const product = bySku('FM-0005');
      const res = await fetch(`${down.url}/api/public/products/${product.id}`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), product);
      assert.equal(
        await seriesValue(down.metrics, 'flashmart_cache_requests_total', { result: 'error' }),
        1,
      );
    } finally {
      await down.close();
    }
  });
});

describe('when PostgreSQL fails', () => {
  it('answers 500 with Cache-Control: no-store and the request id', async () => {
    const pool = createPool(testDatabaseConfig(), silentLogger, 'flashmart-api-test');
    await pool.end();
    const broken = await startApi({ pool });
    try {
      const res = await fetch(`${broken.url}/api/public/products`, {
        headers: { 'x-request-id': 'db-down-1' },
      });
      assert.equal(res.status, 500);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await res.json(), { error: 'internal_error', request_id: 'db-down-1' });
    } finally {
      await broken.close();
    }
  });
});
