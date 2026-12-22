import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  flashProductId,
  FreshnessExporter,
  listPrices,
  OBJECTS,
  priceOf,
} from '../src/freshness.ts';
import {
  fakeClock,
  memoryLogger,
  product,
  PRODUCT_A,
  PRODUCT_B,
  sale,
  seriesValue,
  startFakeApi,
  testMetrics,
  type FakeApi,
} from './helpers.ts';

const STALE = 'flashmart_cdn_stale_seconds';
const SUCCESS = 'flashmart_cdn_probe_success';

function catalog() {
  return [
    product(PRODUCT_A, 100_000),
    product(PRODUCT_B, 250_000, { flash_sale: sale(99_000, '2027-01-05T08:00:00.000Z') }),
  ];
}

describe('price fingerprints', () => {
  it('ignores stock and names, which change without an invalidation', () => {
    const a = product(PRODUCT_A, 100_000, { available: 3, name: 'x' });
    const b = product(PRODUCT_A, 100_000, { available: 0, name: 'y' });
    assert.equal(priceOf(a), priceOf(b));
  });

  it('sees a new list price, a new sale price and a moved sale', () => {
    const base = product(PRODUCT_A, 100_000, {
      flash_sale: sale(90_000, '2027-01-05T08:00:00.000Z'),
    });
    assert.notEqual(priceOf(base), priceOf({ ...base, price_vnd: 110_000 }));
    assert.notEqual(
      priceOf(base),
      priceOf({ ...base, flash_sale: sale(80_000, '2027-01-05T08:00:00.000Z') }),
    );
    assert.notEqual(
      priceOf(base),
      priceOf({ ...base, flash_sale: sale(90_000, '2027-01-05T09:00:00.000Z') }),
    );
    assert.notEqual(priceOf(base), priceOf({ ...base, flash_sale: null }));
  });

  it('compares lists independently of their order', () => {
    const [a, b] = catalog();
    assert.ok(a !== undefined && b !== undefined);
    assert.equal(listPrices([a, b]), listPrices([b, a]));
  });

  it('picks the running or next flash sale, otherwise the first product', () => {
    const later = product(PRODUCT_A, 1, { flash_sale: sale(1, '2027-01-06T00:00:00.000Z') });
    const sooner = product(PRODUCT_B, 1, { flash_sale: sale(1, '2027-01-05T00:00:00.000Z') });
    assert.equal(flashProductId([later, sooner]), PRODUCT_B);
    assert.equal(flashProductId([product(PRODUCT_B, 1), product(PRODUCT_A, 1)]), PRODUCT_B);
    assert.equal(flashProductId([]), undefined);
  });
});

describe('FreshnessExporter against a fake CDN and a fake origin', () => {
  let origin: FakeApi;
  let cdn: FakeApi;
  let clock: ReturnType<typeof fakeClock>;
  let log: ReturnType<typeof memoryLogger>;
  let metrics: ReturnType<typeof testMetrics>;
  const exporters: FreshnessExporter[] = [];

  function exporter(productId?: string) {
    const created = new FreshnessExporter({
      metrics,
      logger: log.logger,
      cdnBaseUrl: cdn.url,
      originBaseUrl: origin.url,
      intervalMs: 30_000,
      timeoutMs: 1_000,
      productId,
      now: clock.now,
    });
    exporters.push(created);
    return created;
  }

  const value = (name: string, object: string) => seriesValue(metrics, name, { object });

  beforeEach(async () => {
    origin = await startFakeApi(catalog());
    cdn = await startFakeApi(catalog());
    clock = fakeClock();
    log = memoryLogger();
    metrics = testMetrics();
  });

  afterEach(async () => {
    await Promise.all(exporters.splice(0).map((e) => e.stop()));
    await origin.close();
    await cdn.close();
  });

  it('exports both series of every object from the start, before any comparison', async () => {
    exporter();
    for (const object of OBJECTS) {
      assert.equal(await value(STALE, object), 0);
      assert.equal(await value(SUCCESS, object), 0);
    }
  });

  it('reports 0 and probe success while the CDN serves the origin prices', async () => {
    const e = exporter();
    await e.runOnce();
    for (const object of OBJECTS) {
      assert.equal(await value(STALE, object), 0, object);
      assert.equal(await value(SUCCESS, object), 1, object);
    }
    // product_flash is the product with the running sale, read through the same path on both sides.
    assert.ok(origin.requests.includes(`/api/public/products/${PRODUCT_B}`));
    assert.ok(cdn.requests.includes(`/api/public/products/${PRODUCT_B}`));
  });

  it('counts seconds since the CDN copy first differed, and returns to 0 when it matches again', async () => {
    const e = exporter();
    await e.runOnce();
    origin.products = [
      product(PRODUCT_A, 100_000),
      product(PRODUCT_B, 199_000, { flash_sale: sale(99_000, '2027-01-05T08:00:00.000Z') }),
    ];

    await e.runOnce();
    assert.equal(await value(STALE, 'product_flash'), 0);
    assert.equal(log.events('freshness.stale').length, 2);
    clock.advance(30_000);
    await e.runOnce();
    clock.advance(30_000);
    await e.runOnce();
    assert.equal(await value(STALE, 'product_flash'), 60);
    assert.equal(await value(STALE, 'product_list'), 60);
    assert.equal(await value(SUCCESS, 'product_flash'), 1);
    assert.equal(log.events('freshness.stale').length, 2, 'logged once per episode');

    cdn.products = origin.products; // the invalidation completed
    clock.advance(30_000);
    await e.runOnce();
    assert.equal(await value(STALE, 'product_flash'), 0);
    assert.equal(await value(STALE, 'product_list'), 0);
    const fresh = log.events('freshness.fresh');
    assert.deepEqual(
      fresh.map((line) => [line['object'], line['stale_seconds']]),
      [
        ['product_list', 90],
        ['product_flash', 90],
      ],
    );
  });

  it('ignores a stock difference', async () => {
    const e = exporter();
    origin.products = catalog().map((p) => ({ ...p, available: 0 }));
    await e.runOnce();
    clock.advance(60_000);
    await e.runOnce();
    assert.equal(await value(STALE, 'product_list'), 0);
    assert.equal(await value(STALE, 'product_flash'), 0);
  });

  it('sets probe_success 0 when the CDN fails, and a known difference keeps counting', async () => {
    const e = exporter();
    origin.products = catalog().map((p) => ({ ...p, price_vnd: p.price_vnd + 1 }));
    await e.runOnce();
    cdn.status = 502;
    clock.advance(45_000);
    await e.runOnce();
    clock.advance(15_000);
    await e.runOnce();
    assert.equal(await value(SUCCESS, 'product_list'), 0);
    assert.equal(await value(SUCCESS, 'product_flash'), 0);
    assert.equal(await value(STALE, 'product_list'), 60);
    const failed = log.events('freshness.probe_failed');
    assert.equal(failed.length, 2, 'the first failure of each object, not every round');
    assert.equal((failed[0]?.['err'] as { message?: string } | undefined)?.message, 'status 502');
    assert.equal(failed[0]?.['side'], 'cdn');

    cdn.status = undefined;
    await e.runOnce();
    assert.equal(await value(SUCCESS, 'product_list'), 1);
    assert.equal(log.events('freshness.probe_recovered').length, 2);
  });

  it('keeps 0 when the origin fails before any difference was seen', async () => {
    const e = exporter();
    origin.status = 500;
    await e.runOnce();
    clock.advance(60_000);
    await e.runOnce();
    assert.equal(await value(SUCCESS, 'product_list'), 0);
    assert.equal(await value(SUCCESS, 'product_flash'), 0);
    assert.equal(await value(STALE, 'product_list'), 0);
    assert.equal(log.events('freshness.probe_failed')[0]?.['side'], 'origin');
  });

  it('treats an answer of the wrong shape as a failed probe', async () => {
    const e = exporter();
    cdn.products = [{ id: PRODUCT_A } as never];
    await e.runOnce();
    assert.equal(await value(SUCCESS, 'product_list'), 0);
  });

  it('compares the configured product, and a new automatic choice starts a new measurement', async () => {
    const fixed = exporter(PRODUCT_A);
    await fixed.runOnce();
    assert.ok(origin.requests.includes(`/api/public/products/${PRODUCT_A}`));
    assert.ok(!origin.requests.includes(`/api/public/products/${PRODUCT_B}`));

    metrics = testMetrics();
    const auto = exporter();
    origin.products = [
      product(PRODUCT_A, 1),
      product(PRODUCT_B, 2, { flash_sale: sale(1, '2027-01-05T08:00:00.000Z') }),
    ];
    cdn.products = [
      product(PRODUCT_A, 1),
      product(PRODUCT_B, 3, { flash_sale: sale(1, '2027-01-05T08:00:00.000Z') }),
    ];
    await auto.runOnce();
    clock.advance(30_000);
    await auto.runOnce();
    assert.equal(await value(STALE, 'product_flash'), 30);
    // The sale moves to product A: product_flash now means A, which the CDN serves correctly.
    origin.products = [
      product(PRODUCT_A, 1, { flash_sale: sale(1, '2027-01-05T08:00:00.000Z') }),
      product(PRODUCT_B, 3),
    ];
    cdn.products = origin.products;
    clock.advance(30_000);
    await auto.runOnce();
    assert.equal(await value(STALE, 'product_flash'), 0);
  });

  it('labels series with the fixed objects only, never an id', async () => {
    const e = exporter();
    await e.runOnce();
    const text = await metrics.registry.metrics();
    const objects = [...text.matchAll(/^flashmart_cdn_\w+\{object="([^"]+)"\}/gm)].map((m) => m[1]);
    assert.deepEqual([...new Set(objects)].sort(), [...OBJECTS].sort());
    assert.doesNotMatch(text, /="[0-9a-f]{8}-[0-9a-f]{4}-/, 'no product id in any label');
    assert.match(
      text,
      /flashmart_http_client_request_duration_seconds_count\{target="cdn",operation="get_product_list",outcome="success"\} 1/,
    );
  });

  it('is ready only after a recent comparison', async () => {
    const e = exporter();
    await assert.rejects(e.checkRecent(), /no comparison finished yet/);
    await e.runOnce();
    await e.checkRecent();
    clock.advance(3 * 30_000 + 1_000 + 1);
    await assert.rejects(e.checkRecent(), /last comparison/);
  });

  it('runs on start, repeats every interval and stops cleanly', async () => {
    const e = new FreshnessExporter({
      metrics,
      logger: log.logger,
      cdnBaseUrl: cdn.url,
      originBaseUrl: origin.url,
      intervalMs: 20,
      timeoutMs: 10,
      productId: undefined,
    });
    exporters.push(e);
    e.start();
    await sleep(120);
    await e.stop();
    const rounds = origin.requests.filter((path) => path === '/api/public/products').length;
    assert.ok(rounds >= 2, `${rounds} rounds`);
    await sleep(60);
    assert.equal(origin.requests.filter((path) => path === '/api/public/products').length, rounds);
  });
});
