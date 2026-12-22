// GD-3 action item (plan 8.2, fix/gd3-stock-check-constraint): migration 0001 adds
// CHECK (available >= 0) to inventory, validated when no row is negative and NOT VALID otherwise,
// and the checkout maps a violation to 409 out_of_stock.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { createPool } from '../../src/db/client.ts';
import { MIGRATIONS_FOLDER, runMigrations } from '../../src/db/migrate.ts';
import { INVENTORY_AVAILABLE_CHECK } from '../../src/db/schema.ts';
import { prepareDatabase, silentLogger } from './api.ts';
import { createDatabaseIfMissing, dropDatabase, testDatabaseConfig } from './harness.ts';

const SCRATCH = 'flashmart_test_gd3';

/** The statements of migration 0001, in order. */
const migration = readFileSync(`${MIGRATIONS_FOLDER}/0001_stock_check.sql`, 'utf8')
  .split('--> statement-breakpoint')
  .map((statement) => statement.trim());

async function constraintState(pool: ReturnType<typeof createPool>) {
  const { rows } = await pool.query<{ convalidated: boolean }>(
    `SELECT convalidated FROM pg_constraint
      WHERE conrelid = 'inventory'::regclass AND conname = $1`,
    [INVENTORY_AVAILABLE_CHECK],
  );
  return rows[0];
}

describe('CHECK (available >= 0) on inventory (GD-3 action item)', () => {
  let pool: ReturnType<typeof createPool>;
  before(async () => {
    await prepareDatabase();
    pool = createPool(testDatabaseConfig(), silentLogger, 'flashmart-api-test');
  });
  after(() => pool.end());

  it('is validated on a database without negative stock', async () => {
    assert.deepEqual(await constraintState(pool), { convalidated: true });
  });

  it('refuses a decrement below zero with 23514 on the named constraint', async () => {
    await assert.rejects(
      pool.query(
        `UPDATE inventory SET available = available - (initial + 1)
          WHERE product_id = (SELECT product_id FROM inventory LIMIT 1)`,
      ),
      (err: unknown) =>
        (err as { code?: string }).code === '23514' &&
        (err as { constraint?: string }).constraint === INVENTORY_AVAILABLE_CHECK,
    );
  });

  it('never fails on an oversold database: NOT VALID until the rows are repaired', async () => {
    await dropDatabase(SCRATCH);
    await createDatabaseIfMissing(SCRATCH);
    const scratch = createPool(testDatabaseConfig(SCRATCH), silentLogger, 'flashmart-api-test');
    try {
      // The schema as version 1 left it after GD-3: migrated, constraint absent, one row negative.
      await runMigrations(scratch);
      await scratch.query(`ALTER TABLE inventory DROP CONSTRAINT ${INVENTORY_AVAILABLE_CHECK}`);
      await scratch.query(
        `INSERT INTO products (sku, name, price_vnd, image_path) VALUES ('FM-9999', 'x', 1, '/x.png')`,
      );
      await scratch.query(
        `INSERT INTO inventory (product_id, initial, available)
         SELECT id, 100, -3 FROM products WHERE sku = 'FM-9999'`,
      );

      for (const statement of migration) await scratch.query(statement);
      assert.deepEqual(await constraintState(scratch), { convalidated: false });
      // New writes are checked at once, even before validation.
      await assert.rejects(
        scratch.query(`UPDATE inventory SET available = -4 WHERE available = -3`),
        (err: unknown) => (err as { code?: string }).code === '23514',
      );

      // Repair (docs/gamedays/GD-3.md), then validate.
      await scratch.query(`UPDATE inventory SET available = 0 WHERE available < 0`);
      await scratch.query(`ALTER TABLE inventory VALIDATE CONSTRAINT ${INVENTORY_AVAILABLE_CHECK}`);
      assert.deepEqual(await constraintState(scratch), { convalidated: true });
    } finally {
      await scratch.end();
      await dropDatabase(SCRATCH);
    }
  });
});
