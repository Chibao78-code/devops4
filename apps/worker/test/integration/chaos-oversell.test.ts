// GD-3 on the data (architecture.md section 8, plan 8.2): the api's chaos switch `oversell`, the
// local stand-in of the `...-oversell` image, sells more units than the stock when 200 checkouts
// race for 100 units, and the worker's business-metrics job turns that into
// flashmart_inventory_oversold_units > 0, the condition of InventoryOversold
// (observability/prometheus/rules/business.rules.yml). With chaos disabled, the same switch value
// is refused and the same load sells exactly the stock.
import { ApiChaos, API_FAULTS } from '@flashmart/api/src/chaos.ts';
import { createDatabase } from '@flashmart/api/src/db/client.ts';
import { FLASH_SALE_SKU, FLASH_SALE_STOCK } from '@flashmart/api/src/db/seed.ts';
import { createApiMetrics } from '@flashmart/api/src/metrics.ts';
import { Orders } from '@flashmart/api/src/orders.ts';
import type { PaymentClient } from '@flashmart/api/src/payment-client.ts';
import { JOB_OPTIONS } from '@flashmart/jobs';
import { Chaos, createMetrics } from '@flashmart/telemetry';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import type { Pool } from 'pg';
import { createPool } from '../../src/db.ts';
import { memoryLogger } from '../helpers.ts';
import {
  prepareDatabase,
  startWorker,
  testDatabaseConfig,
  waitFor,
  type TestWorker,
} from './harness.ts';
import { productBySku } from './orders.ts';

const CHAOS_TOKEN = 'chaos-fixture-'.repeat(2);
const ORDERS = 200;

let pool: Pool;
let worker: TestWorker | undefined;

before(() => {
  pool = createPool(testDatabaseConfig(), memoryLogger('silent').logger, 'flashmart-worker-test');
});
afterEach(async () => {
  await worker?.close();
  worker = undefined;
});
after(async () => {
  await pool.end();
});

/** The api's checkout with its chaos switches, without HTTP, payment gateway, queue or rate limits. */
function checkout(chaosEnabled: boolean) {
  const metrics = createMetrics({ version: 'test', commit: 'test', defaultMetrics: false });
  const logger = memoryLogger('silent').logger;
  const chaos = new Chaos({
    faults: API_FAULTS,
    appEnv: 'local',
    chaosEnabled,
    token: CHAOS_TOKEN,
    metrics,
    logger,
  });
  const orders = new Orders({
    db: createDatabase(pool),
    metrics: createApiMetrics(metrics.registry, pool),
    logger,
    payments: {
      createSession: () => Promise.resolve({ pay_url: `/pay/${randomUUID()}` }),
    } as unknown as PaymentClient,
    jobs: { enqueueOrderExpiry: () => Promise.resolve(true) },
    limits: { checkOrder: () => Promise.resolve(undefined) },
    chaos: new ApiChaos({ chaos, pool, logger }),
  });
  return { chaos, orders };
}

/** 200 simultaneous one-unit orders of the flash sale product; resolves with the number placed. */
async function race(orders: Orders, productId: string): Promise<number> {
  const results = await Promise.allSettled(
    Array.from({ length: ORDERS }, () =>
      orders.place({ customer_ref: randomUUID(), items: [{ product_id: productId, quantity: 1 }] }),
    ),
  );
  return results.filter((result) => result.status === 'fulfilled').length;
}

/** Runs business-metrics once and reads flashmart_inventory_oversold_units of `sku`. */
async function oversoldUnits(sku: string): Promise<number> {
  worker = await startWorker({ consume: ['business-metrics'] });
  const running = worker;
  const runs = () =>
    running.log.events('job.completed').filter((line) => line['queue'] === 'business-metrics')
      .length;
  const before = runs();
  await running.app.queues['business-metrics'].add(
    'business-metrics',
    {},
    JOB_OPTIONS['business-metrics'],
  );
  await waitFor('a business-metrics run', () => (runs() > before ? true : undefined));
  const text = await (await fetch(`${running.internalUrl}/metrics`)).text();
  const match = new RegExp(
    `^flashmart_inventory_oversold_units\\{sku="${sku}"\\} (-?\\d+)$`,
    'm',
  ).exec(text);
  assert.ok(match, `flashmart_inventory_oversold_units for ${sku} in /metrics`);
  return Number(match[1]);
}

describe('chaos switch oversell and InventoryOversold (GD-3)', () => {
  it('is inert while chaos is disabled: 200 orders for 100 units sell exactly 100', async () => {
    await prepareDatabase();
    const { chaos, orders } = checkout(false);
    assert.equal(chaos.update({ oversell: 1 }).ok, false);
    const product = await productBySku(pool, FLASH_SALE_SKU);
    assert.equal(product.available, FLASH_SALE_STOCK);

    assert.equal(await race(orders, product.id), FLASH_SALE_STOCK);
    assert.equal((await productBySku(pool, FLASH_SALE_SKU)).available, 0);
    assert.equal(await oversoldUnits(FLASH_SALE_SKU), 0, 'InventoryOversold stays false');
  });

  it('sells more than the stock when on, and the InventoryOversold condition becomes true', async () => {
    await prepareDatabase();
    const { chaos, orders } = checkout(true);
    assert.equal(chaos.update({ oversell: 1 }).ok, true);
    const product = await productBySku(pool, FLASH_SALE_SKU);

    const placed = await race(orders, product.id);
    assert.ok(placed > FLASH_SALE_STOCK, `placed ${placed} orders for ${FLASH_SALE_STOCK} units`);
    const after = await productBySku(pool, FLASH_SALE_SKU);
    assert.equal(after.available, FLASH_SALE_STOCK - placed, 'every placed order took a unit');
    assert.ok(after.available < 0, 'no CHECK (available >= 0) in version 1 (GD-3)');
    // flashmart_inventory_oversold_units > 0 is the expression of InventoryOversold.
    assert.equal(await oversoldUnits(FLASH_SALE_SKU), placed - FLASH_SALE_STOCK);
  });
});
