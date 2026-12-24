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
