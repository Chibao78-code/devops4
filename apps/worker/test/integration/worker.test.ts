import { confirmationEmailJob, orderExpiryJob } from '@flashmart/jobs';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { createPool } from '../../src/db.ts';
import { memoryLogger, seriesValue } from '../helpers.ts';
import { closedPortUrl } from '../fake-web.ts';
import {
  clearTestRedis,
  prepareDatabase,
  startWorker,
  TEST_REDIS_URL,
  testDatabaseConfig,
  waitFor,
  type TestWorker,
} from './harness.ts';
import { available, orderRow, placeOrder, productBySku } from './orders.ts';
import type { Pool } from 'pg';

let redis: Redis;
let pool: Pool;
let worker: TestWorker | undefined;

before(() => {
  redis = new Redis(TEST_REDIS_URL);
  pool = createPool(testDatabaseConfig(), memoryLogger('silent').logger, 'flashmart-worker-test');
});
beforeEach(async () => {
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

describe('internal server (architecture.md section 7.5)', () => {
  it('answers /healthz, /readyz with PostgreSQL and Redis checks, and /metrics', async () => {
    worker = await startWorker({ consume: [] });
    const health = await fetch(`${worker.internalUrl}/healthz`);
    assert.equal(health.status, 200);
    const ready = await fetch(`${worker.internalUrl}/readyz`);
    assert.equal(ready.status, 200);
    assert.deepEqual(((await ready.json()) as { checks: unknown }).checks, {
      postgres: 'ok',
      redis: 'ok',
    });
    const metrics = await (await fetch(`${worker.internalUrl}/metrics`)).text();
    assert.match(metrics, /^flashmart_build_info\{/m);
    assert.match(metrics, /^flashmart_queue_jobs\{queue="order-expiry",state="delayed"\} 0$/m);
    assert.match(metrics, /^flashmart_db_pool_connections\{state="total"\}/m);
    assert.match(
      metrics,
      /^flashmart_queue_job_duration_seconds_count\{queue="email",status="failed"\} 0$/m,
    );

    worker.health.startShutdown();
    assert.equal((await fetch(`${worker.internalUrl}/readyz`)).status, 503);
  });

  it('is not ready while Redis is unreachable, and /metrics still answers', async () => {
    const url = (await closedPortUrl('/15')).replace('http:', 'redis:');
    worker = await startWorker({ consume: [], redisUrl: url, start: false });
    const ready = await fetch(`${worker.internalUrl}/readyz`);
    assert.equal(ready.status, 503);
    const { checks } = (await ready.json()) as { checks: Record<string, string> };
    assert.equal(checks['postgres'], 'ok');
    assert.notEqual(checks['redis'], 'ok');
    const metrics = await fetch(`${worker.internalUrl}/metrics`);
    assert.equal(metrics.status, 200);
    assert.doesNotMatch(await metrics.text(), /^flashmart_queue_jobs\{/m);
  });
});

describe('startup reconciliation of order-expiry (BR-P71, D7; AC-S1-07-04)', () => {
  it('recreates a job per pending order, expires the overdue one at once, and adds nothing on restart', async () => {
    const product = await productBySku(pool, 'FM-0003');
    const due = await placeOrder(pool, {
      productId: product.id,
      quantity: 2,
      expiresInMs: -60_000,
    });
    const later = await placeOrder(pool, { productId: product.id, quantity: 1 });
    const latest = await placeOrder(pool, {
      productId: product.id,
      quantity: 1,
      requestId: 'order-req-9',
    });
    await placeOrder(pool, { productId: product.id, quantity: 1, status: 'paid' });
    // The queue is empty, as after Redis lost its data.
    assert.equal(await redis.dbsize(), 0);

    worker = await startWorker({ consume: ['order-expiry'] });
    const [reconciled] = worker.log.events('order.expiry.reconciled');
    assert.equal(reconciled?.['pending_orders'], 3);
    assert.equal(reconciled?.['level'], 'info');

    const queue = worker.app.queues['order-expiry'];
    await waitFor('the overdue order to expire', async () =>
      (await orderRow(pool, due.id)).status === 'expired' ? true : undefined,
    );
    for (const order of [later, latest]) {
      const job = await queue.getJob(order.id);
      assert.equal(await job?.getState(), 'delayed', order.id);
    }
    assert.deepEqual((await queue.getJob(latest.id))?.data, {
      order_id: latest.id,
      request_id: 'order-req-9',
    });
    assert.equal((await orderRow(pool, later.id)).status, 'pending_payment');
    // 5 units reserved, the 2 of the expired order came back.
    assert.equal(await available(pool, product.id), product.available - 3);

    await worker.close();
    worker = await startWorker({ consume: ['order-expiry'] });
    assert.equal(worker.log.events('order.expiry.reconciled')[0]?.['pending_orders'], 2);
    const counts = await worker.app.queues['order-expiry'].getJobCounts(
      'delayed',
      'waiting',
      'active',
      'completed',
      'failed',
    );
    assert.deepEqual(counts, { delayed: 2, waiting: 0, active: 0, completed: 1, failed: 0 });
  });
});

describe('business-metrics (BR-P88, BR-P89; AC-S1-07-09)', () => {
  it('reports available stock, oversold units and orders stuck for more than 20 minutes', async () => {
    const oversold = await productBySku(pool, 'FM-0001');
    const fine = await productBySku(pool, 'FM-0002');
    assert.equal(oversold.initial, 100);
    // 103 units of pending and paid orders for 100 units of stock: written straight into the
    // database, as the oversell of GD-3 would leave them.
    await placeOrder(pool, { productId: oversold.id, quantity: 60, status: 'paid' });
    await placeOrder(pool, { productId: oversold.id, quantity: 43 });
    await placeOrder(pool, { productId: oversold.id, quantity: 5, status: 'expired' });
    await placeOrder(pool, { productId: fine.id, quantity: 2, createdAgoMs: 21 * 60_000 });
    await placeOrder(pool, { productId: fine.id, quantity: 1, createdAgoMs: 19 * 60_000 });

    worker = await startWorker({ consume: ['business-metrics'] });
    const scheduler =
      await worker.app.queues['business-metrics'].getJobScheduler('business-metrics');
    assert.equal(scheduler?.every, 30_000);
    const metrics = worker.metrics;
    await waitFor('the first business-metrics run', () =>
      worker?.log.events('job.completed').find((line) => line['queue'] === 'business-metrics'),
    );

    const gauge = (name: string, sku: string) => seriesValue(metrics, name, { sku });
    assert.equal(
      await gauge('flashmart_inventory_available_units', 'FM-0001'),
      await available(pool, oversold.id),
    );
    assert.equal(await gauge('flashmart_inventory_oversold_units', 'FM-0001'), 3);
    assert.equal(await gauge('flashmart_inventory_oversold_units', 'FM-0002'), 0);
    assert.equal(await gauge('flashmart_inventory_available_units', 'FM-0002'), fine.available - 3);
    assert.equal(await seriesValue(metrics, 'flashmart_orders_pending_stuck'), 1);
    assert.equal(
      worker.log.events('job.completed').find((line) => line['queue'] === 'business-metrics')?.[
        'level'
      ],
      'debug',
    );
    assert.ok(
      ((await seriesValue(metrics, 'flashmart_db_query_duration_seconds_count', {
        query: 'business_metrics_inventory',
      })) ?? 0) >= 1,
    );

    // Upserting the scheduler again on a restart never adds a second schedule.
    await worker.close();
    worker = await startWorker({ consume: ['business-metrics'] });
    assert.equal(await worker.app.queues['business-metrics'].getJobSchedulersCount(), 1);
  });
});

describe('queue gauges (spec section 6.7; AC-S1-07-10)', () => {
  it('counts delayed and waiting jobs and measures the oldest waiting one from when it was due', async () => {
    const queues = {
      expiry: new Queue('order-expiry', { connection: redis }),
      email: new Queue('email', { connection: redis }),
    };
    try {
      const expiry = orderExpiryJob({
        id: randomUUID(),
        expiresAt: new Date(Date.now() + 600_000),
      });
      await queues.expiry.add(expiry.name, expiry.data, expiry.opts);
      for (let i = 0; i < 3; i += 1) {
        const email = confirmationEmailJob({
          orderId: randomUUID(),
          to: 'customer@flashmart.test',
          subject: 's',
          text: 't',
        });
        // Created 60 s ago: what a paused e-mail queue shows after a minute.
        await queues.email.add(email.name, email.data, {
          ...email.opts,
          timestamp: Date.now() - 60_000 + i,
        });
      }
      // No e-mail consumer runs, so the e-mail jobs stay waiting.
      worker = await startWorker({ consume: [] });
      const metrics = worker.metrics;
      const jobs = (queue: string, state: string) =>
        seriesValue(metrics, 'flashmart_queue_jobs', { queue, state });
      const oldest = (queue: string) =>
        seriesValue(metrics, 'flashmart_queue_oldest_waiting_seconds', { queue });
      assert.equal(await jobs('order-expiry', 'delayed'), 1);
      assert.equal(await jobs('email', 'waiting'), 3);
      const age = (await oldest('email')) ?? 0;
      assert.ok(age >= 60 && age < 65, `oldest e-mail waits ${age} s`);
      assert.equal(await oldest('order-expiry'), 0, 'a delayed job is not waiting');
    } finally {
      await queues.expiry.close();
      await queues.email.close();
    }
  });
});
