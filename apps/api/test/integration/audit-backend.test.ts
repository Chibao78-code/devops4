// Regression tests of the backend audit (22/12/2026): behaviour the other suites did not cover.
// Each test names its finding (AUD-backend-NN, report audit-backend.md).
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { adminRequest, adminToken, productRow, seedAdmin, sleep } from './admin-helpers.ts';
import { clearTestRedis, prepareDatabase, startApi, type TestApi } from './api.ts';

let api: TestApi;
let token: string;

before(async () => {
  await prepareDatabase();
  api = await startApi({ rateLimits: { loginPerIp: 1_000 } });
  await clearTestRedis(api.redis);
  await seedAdmin(api.pool);
  token = await adminToken(api);
});
after(async () => {
  await api.close();
});

describe('payment callback body limit', () => {
  it('refuses a body over 16 KiB with 413 whatever its Content-Type (BR-P23 step 1, AUD-backend-04)', async () => {
    for (const type of ['text/plain', 'application/octet-stream']) {
      const res = await fetch(`${api.url}/api/payments/callback`, {
        method: 'POST',
        headers: { 'content-type': type, 'x-timestamp': '1', 'x-signature': 'sha256=00' },
        body: 'a'.repeat(17_000),
      });
      assert.equal(res.status, 413, type);
    }
  });
});

describe('admin changes during checkouts', () => {
  it('a stock change and a checkout of the same product do not deadlock (AUD-backend-01)', async () => {
    const product = await productRow(api.pool, 'FM-0002');
    const checkout = await api.pool.connect();
    try {
      // The statements of Orders.place, paused after the stock reservation.
      await checkout.query('BEGIN');
      await checkout.query(
        'UPDATE inventory SET available = available - 1 WHERE product_id = $1 AND available >= 1',
        [product.id],
      );
      // The admin change now waits for the inventory row the checkout holds.
      const change = adminRequest(api, 'PATCH', `/api/admin/products/${product.id}`, {
        token,
        body: { stock_delta: 5 },
      });
      await sleep(300);
      const { rows } = await checkout.query<{ id: string }>(
        `INSERT INTO orders (total_vnd, customer_ref, expires_at)
         VALUES ($1, 'audit-deadlock', now() + interval '15 minutes') RETURNING id`,
        [product.price_vnd],
      );
      // The foreign key to products takes FOR KEY SHARE on the product row.
      await checkout.query(
        `INSERT INTO order_items (order_id, product_id, quantity, unit_price_vnd)
         VALUES ($1, $2, 1, $3)`,
        [rows[0]?.id, product.id, product.price_vnd],
      );
      await checkout.query('COMMIT');
      const res = await change;
      assert.equal(res.status, 200, await res.text());
      const after = await productRow(api.pool, 'FM-0002');
      assert.equal(after.available, product.available - 1 + 5);
      assert.equal(after.initial, product.initial + 5);
    } catch (err) {
      await checkout.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      checkout.release();
    }
  });
});

/** Waits until `count` sessions of the test database wait for a lock (pg_stat_activity). */
async function lockWaits(count: number, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await api.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if ((rows[0]?.n ?? 0) >= count) return;
    if (Date.now() > deadline)
      assert.fail(`${rows[0]?.n ?? 0} session(s) wait for a lock, not ${count}`);
    await sleep(50);
  }
}

/** Holds a lock on flash_sales that the INSERT of createFlashSale waits for, until commit. */
async function holdFlashSaleInserts() {
  const blocker = await api.pool.connect();
  await blocker.query('BEGIN');
  // SHARE conflicts with the ROW EXCLUSIVE of an INSERT, not with the ACCESS SHARE of a SELECT.
  await blocker.query('LOCK TABLE flash_sales IN SHARE MODE');
  let held = true;
  return {
    release: async () => {
      if (!held) return;
      held = false;
      await blocker.query('COMMIT').catch(() => undefined);
      blocker.release();
    },
  };
}

describe('flash sale creation during checkouts (REM-05)', () => {
  const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

  it('a checkout of the product completes while a sale creation holds the product lock', async () => {
    const product = await productRow(api.pool, 'FM-0003');
    const blocker = await holdFlashSaleInserts();
    let sale: Promise<Response> | undefined;
    const checkout = await api.pool.connect();
    try {
      // createFlashSale locks the product, finds no overlap, then waits at its INSERT: it holds
      // the product lock from now on.
      sale = adminRequest(api, 'POST', '/api/admin/flash-sales', {
        token,
        body: {
          product_id: product.id,
          sale_price_vnd: product.price_vnd - 1_000,
          starts_at: days(40),
          ends_at: days(41),
          per_order_limit: 2,
        },
      });
      await lockWaits(1);
      // The statements of Orders.place. The foreign key of order_items takes FOR KEY SHARE on the
      // product row: FOR UPDATE blocks it, FOR NO KEY UPDATE does not.
      await checkout.query('BEGIN');
      await checkout.query(`SET LOCAL lock_timeout = '3s'`);
      await checkout.query(
        'UPDATE inventory SET available = available - 1 WHERE product_id = $1 AND available >= 1',
        [product.id],
      );
      const { rows } = await checkout.query<{ id: string }>(
        `INSERT INTO orders (total_vnd, customer_ref, expires_at)
         VALUES ($1, 'audit-sale-lock', now() + interval '15 minutes') RETURNING id`,
        [product.price_vnd],
      );
      await checkout.query(
        `INSERT INTO order_items (order_id, product_id, quantity, unit_price_vnd)
         VALUES ($1, $2, 1, $3)`,
        [rows[0]?.id, product.id, product.price_vnd],
      );
      await checkout.query('COMMIT');
      // The sale creation is still waiting: the checkout did not need it to finish.
      const { rows: waiting } = await api.pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      assert.equal(waiting[0]?.n, 1);
    } catch (err) {
      await checkout.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      checkout.release();
      await blocker.release();
    }
    const res = await sale;
    assert.equal(res.status, 201, await res.text());
    assert.equal((await productRow(api.pool, 'FM-0003')).available, product.available - 1);
  });

  it('two sale creations of the same product still run one after the other (BR-A41)', async () => {
    const product = await productRow(api.pool, 'FM-0004');
    const body = {
      product_id: product.id,
      sale_price_vnd: product.price_vnd - 1_000,
      starts_at: days(50),
      ends_at: days(51),
      per_order_limit: 2,
    };
    const blocker = await holdFlashSaleInserts();
    let responses: Response[];
    try {
      // The first creation holds the product lock and waits at its INSERT.
      const first = adminRequest(api, 'POST', '/api/admin/flash-sales', { token, body });
      await lockWaits(1);
      // The second must wait for that lock, before its overlap check; without it, it would find
      // no overlap and insert a second sale for the same hours.
      const second = adminRequest(api, 'POST', '/api/admin/flash-sales', { token, body });
      await lockWaits(2);
      await blocker.release();
      responses = await Promise.all([first, second]);
    } finally {
      await blocker.release();
    }
    const statuses = responses.map((res) => res.status).sort();
    assert.deepEqual(statuses, [201, 409]);
    const refused = responses.find((res) => res.status === 409);
    assert.equal(((await refused?.json()) as { error?: string }).error, 'flash_sale_overlap');
    const { rows } = await api.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM flash_sales WHERE product_id = $1',
      [product.id],
    );
    assert.equal(rows[0]?.n, 1);
  });
});
