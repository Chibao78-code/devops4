// AC-S1-08-08: admin stock changes keep flashmart_inventory_oversold_units at 0 (S1-08 BR-A32,
// BR-A33; TL decision D18). The change runs the api's AdminProducts against the test database, the
// way order-flow.test.ts runs the api's Payments, and the worker's business-metrics job computes the
// gauge that alert InventoryOversold reads from /metrics.
import { AdminProducts } from '@flashmart/api/src/admin-products.ts';
import { createDatabase } from '@flashmart/api/src/db/client.ts';
import { HttpError } from '@flashmart/api/src/http.ts';
import { createApiMetrics } from '@flashmart/api/src/metrics.ts';
import { JOB_OPTIONS } from '@flashmart/jobs';
import { createMetrics } from '@flashmart/telemetry';
import { Redis } from 'ioredis';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import type { Pool } from 'pg';
import { createPool } from '../../src/db.ts';
import { memoryLogger } from '../helpers.ts';
import {
  clearTestRedis,
  prepareDatabase,
  startWorker,
  TEST_REDIS_URL,
  testDatabaseConfig,
  waitFor,
  type TestWorker,
} from './harness.ts';
import { placeOrder, productBySku } from './orders.ts';

let redis: Redis;
let pool: Pool;
let worker: TestWorker | undefined;

before(async () => {
  redis = new Redis(TEST_REDIS_URL);
  pool = createPool(testDatabaseConfig(), memoryLogger('silent').logger, 'flashmart-worker-test');
  await prepareDatabase();
  await clearTestRedis(redis);
});
afterEach(async () => {
  await worker?.close();
  worker = undefined;
});
after(async () => {
  await pool.end();
  await redis.quit();
});

/** Runs business-metrics once more and returns the two gauges of `sku` from the worker's /metrics. */
async function scrapeAfterRun(running: TestWorker, sku: string) {
  const runs = () =>
    running.log.events('job.completed').filter((line) => line['queue'] === 'business-metrics')
      .length;
  const before = runs();
  await running.app.queues['business-metrics'].add(
    'business-metrics',
    {},
    JOB_OPTIONS['business-metrics'],
  );
  await waitFor('the next business-metrics run', () => (runs() > before ? true : undefined));
  const text = await (await fetch(`${running.internalUrl}/metrics`)).text();
  const gauge = (name: string) => {
    const match = new RegExp(`^${name}\\{sku="${sku}"\\} (-?\\d+)$`, 'm').exec(text);
    assert.ok(match, `${name} for ${sku} in /metrics`);
    return Number(match[1]);
  };
  return {
    oversold: gauge('flashmart_inventory_oversold_units'),
    available: gauge('flashmart_inventory_available_units'),
  };
}

describe('admin stock changes and InventoryOversold (AC-S1-08-08)', () => {
  it('keeps oversold at 0 after every restock and reduction, down to available = 0', async () => {
    const product = await productBySku(pool, 'FM-0002');
    assert.deepEqual([product.initial, product.available], [5_000, 5_000]);
    // 7 units held by a pending order and 3 sold: initial - available = 10.
    await placeOrder(pool, { productId: product.id, quantity: 7 });
    await placeOrder(pool, { productId: product.id, quantity: 3, status: 'paid' });

    worker = await startWorker({ consume: ['business-metrics'] });
    const admin = new AdminProducts({
      db: createDatabase(pool),
      redis,
      metrics: createApiMetrics(
        createMetrics({ version: 'test', commit: 'test', defaultMetrics: false }).registry,
        pool,
      ),
      logger: memoryLogger('silent').logger,
      jobs: { enqueueCdnInvalidation: () => Promise.resolve(true) },
    });
    const actor = { id: randomUUID(), username: 'admin', sessionId: randomUUID() };

    assert.deepEqual(await scrapeAfterRun(worker, 'FM-0002'), { oversold: 0, available: 4_990 });
    let available = 4_990;
    for (const delta of [50, -1_000, 7, -4_047, 100, -100]) {
      const changed = await admin.update(product.id, { stock_delta: delta }, actor);
      available += delta;
      assert.equal(changed.available, available, `after ${delta}`);
      assert.equal(changed.initial - changed.available, 10, `held and sold units after ${delta}`);
      assert.deepEqual(
        await scrapeAfterRun(worker, 'FM-0002'),
        { oversold: 0, available },
        `after ${delta}`,
      );
    }
    assert.equal(available, 0, 'the last change took available to 0');

    // One unit more is refused, so initial never drops below the 10 units held or sold.
    await assert.rejects(
      admin.update(product.id, { stock_delta: -1 }, actor),
      (err: unknown) => err instanceof HttpError && err.code === 'stock_out_of_range',
    );
    assert.deepEqual(await scrapeAfterRun(worker, 'FM-0002'), { oversold: 0, available: 0 });
  });
});
