import { createLogger } from '@flashmart/telemetry';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Pool } from 'pg';
import { API_STATEMENT_TIMEOUT_MS, createDatabase, createPool } from '../../src/db/client.ts';
import { MIGRATIONS_FOLDER, runMigrations } from '../../src/db/migrate.ts';
import {
  FLASH_SALE,
  FLASH_SALE_SKU,
  FLASH_SALE_STOCK,
  REGULAR_STOCK,
  seed,
} from '../../src/db/seed.ts';
import { createDatabaseIfMissing, dropDatabase, testDatabaseConfig } from './harness.ts';

// A database of its own, created empty and dropped at the end, so the test starts from nothing.
const DATABASE = 'flashmart_test_migrate';
const logger = createLogger({
  service: 'api-test',
  env: 'local',
  version: 'test',
  level: 'silent',
});

async function count(pool: Pool, table: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
  return rows[0]?.n ?? -1;
}

describe('migrations and seed on a new database (S1-02)', () => {
  let pool: Pool;

  before(async () => {
    await dropDatabase(DATABASE);
    await createDatabaseIfMissing(DATABASE);
    pool = createPool(testDatabaseConfig(DATABASE), logger, 'flashmart-api-test');
  });

  after(async () => {
    await pool.end();
    await dropDatabase(DATABASE);
  });

  it('applies every migration, and running again changes nothing', async () => {
    await runMigrations(pool);
    await runMigrations(pool);

    const { rows } = await pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1",
    );
    assert.deepEqual(
      rows.map((row) => row.table_name),
      ['admin_users', 'flash_sales', 'inventory', 'order_items', 'orders', 'payments', 'products'],
    );
    const migrations = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER });
    assert.ok(migrations.length >= 1);
    assert.equal(await count(pool, 'drizzle.__drizzle_migrations'), migrations.length);
  });

  it('seeds 50 products and one flash sale of 100 units; running again adds nothing', async () => {
    const db = createDatabase(pool);
    assert.deepEqual(await seed(db), {
      productsCreated: 50,
      inventoryCreated: 50,
      flashSalesCreated: 1,
      adminSeeded: false,
    });
    assert.deepEqual(await seed(db), {
      productsCreated: 0,
      inventoryCreated: 0,
      flashSalesCreated: 0,
      adminSeeded: false,
    });

    assert.equal(await count(pool, 'products'), 50);
    assert.equal(await count(pool, 'inventory'), 50);
    assert.equal(await count(pool, 'flash_sales'), 1);

    const { rows } = await pool.query<{
      initial: number;
      available: number;
      sale_price_vnd: number;
      per_order_limit: number;
      active: boolean;
    }>(
      `SELECT i.initial, i.available, f.sale_price_vnd, f.per_order_limit,
              f.starts_at <= now() AND now() < f.ends_at AS active
         FROM products p
         JOIN inventory i ON i.product_id = p.id
         JOIN flash_sales f ON f.product_id = p.id
        WHERE p.sku = $1`,
      [FLASH_SALE_SKU],
    );
    assert.deepEqual(rows, [
      {
        initial: FLASH_SALE_STOCK,
        available: FLASH_SALE_STOCK,
        sale_price_vnd: FLASH_SALE.salePriceVnd,
        per_order_limit: FLASH_SALE.perOrderLimit,
        active: true,
      },
    ]);
    assert.equal(FLASH_SALE_STOCK, 100);

    const regular = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM inventory WHERE initial = $1 AND available = $1',
      [REGULAR_STOCK],
    );
    assert.equal(regular.rows[0]?.n, 49);
  });

  it('keeps stock and prices that changed after the first seed', async () => {
    await pool.query("UPDATE products SET price_vnd = 123000 WHERE sku = 'FM-0002'");
    await pool.query(
      `UPDATE inventory SET available = 7
        WHERE product_id = (SELECT id FROM products WHERE sku = $1)`,
      [FLASH_SALE_SKU],
    );
    await seed(createDatabase(pool));

    const { rows } = await pool.query<{ sku: string; price_vnd: number; available: number }>(
      `SELECT p.sku, p.price_vnd, i.available FROM products p JOIN inventory i ON i.product_id = p.id
        WHERE p.sku IN ($1, 'FM-0002') ORDER BY p.sku`,
      [FLASH_SALE_SKU],
    );
    assert.deepEqual(rows, [
      { sku: FLASH_SALE_SKU, price_vnd: 9_990_000, available: 7 },
      { sku: 'FM-0002', price_vnd: 123_000, available: REGULAR_STOCK },
    ]);
  });

  it('has no CHECK (available >= 0) yet: game day GD-3 must be able to oversell', async () => {
    await pool.query(
      `UPDATE inventory SET available = -1
        WHERE product_id = (SELECT id FROM products WHERE sku = 'FM-0003')`,
    );
  });
});

describe('api connection settings (D75)', () => {
  it('limits every statement on api connections to API_STATEMENT_TIMEOUT_MS', async () => {
    const pool = createPool(testDatabaseConfig(), logger, 'flashmart-api-test');
    try {
      const { rows } = await pool.query<{ ms: string }>(
        "SELECT setting AS ms FROM pg_settings WHERE name = 'statement_timeout'",
      );
      assert.equal(Number(rows[0]?.ms), API_STATEMENT_TIMEOUT_MS);
      await assert.rejects(
        pool.query('SET LOCAL statement_timeout = 50; SELECT pg_sleep(1)'),
        /statement timeout/,
      );
    } finally {
      await pool.end();
    }
  });
});
