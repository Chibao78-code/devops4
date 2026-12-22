// Shared setup for integration tests against the local PostgreSQL and Redis (npm run infra:up).
// The tests own the database flashmart_test (and flashmart_test_* ones they create) and Redis
// database 15: they empty or drop them. Every helper refuses other database names.
import { escapeIdentifier, Pool } from 'pg';
import type { DatabaseConfig } from '../../src/db/client.ts';

export const TEST_DATABASE = 'flashmart_test';
export const TEST_REDIS_URL = process.env['TEST_REDIS_URL'] ?? 'redis://127.0.0.1:6379/15';
export const TEST_HMAC_SECRET = 'integration-test-hmac-secret-0123456789';
/** JWT_SECRET of the test api: a fixture, not a real secret (at least 32 characters). */
export const FIXTURE_JWT_SECRET = 'fixture-jwt-signing-value-for-integration-tests-only';

const TEST_DATABASE_NAME = /^flashmart_test(_[a-z0-9_]+)?$/;

export function testDatabaseConfig(database = TEST_DATABASE): DatabaseConfig {
  const password = process.env['POSTGRES_PASSWORD'];
  if (password === undefined || password === '') {
    throw new Error('POSTGRES_PASSWORD is not set: copy .env.example to .env, or export it.');
  }
  return {
    POSTGRES_HOST: process.env['POSTGRES_HOST'] ?? '127.0.0.1',
    POSTGRES_PORT: Number(process.env['POSTGRES_PORT'] ?? 5432),
    POSTGRES_USER: process.env['POSTGRES_USER'] ?? 'flashmart',
    POSTGRES_PASSWORD: password,
    POSTGRES_DB: database,
    DB_POOL_MAX: 10,
  };
}

function assertTestDatabase(name: string): void {
  if (!TEST_DATABASE_NAME.test(name)) {
    throw new Error(`refusing to touch database "${name}": not a test database`);
  }
}

/** Runs `fn` on the `postgres` maintenance database, where CREATE and DROP DATABASE are allowed. */
async function onMaintenanceDatabase<T>(fn: (pool: Pool) => Promise<T>): Promise<T> {
  const config = testDatabaseConfig();
  const pool = new Pool({
    host: config.POSTGRES_HOST,
    port: config.POSTGRES_PORT,
    user: config.POSTGRES_USER,
    password: config.POSTGRES_PASSWORD,
    database: 'postgres',
    max: 1,
  });
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

export async function createDatabaseIfMissing(name: string): Promise<void> {
  assertTestDatabase(name);
  await onMaintenanceDatabase(async (pool) => {
    const existing = await pool.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (existing.rowCount === 0) {
      await pool.query(`CREATE DATABASE ${escapeIdentifier(name)}`);
    }
  });
}

export async function dropDatabase(name: string): Promise<void> {
  assertTestDatabase(name);
  await onMaintenanceDatabase((pool) =>
    pool.query(`DROP DATABASE IF EXISTS ${escapeIdentifier(name)} WITH (FORCE)`),
  );
}

/** Empties every application table of a test database. */
export async function truncateAll(pool: Pool): Promise<void> {
  const { rows } = await pool.query<{ name: string }>('SELECT current_database() AS name');
  assertTestDatabase(rows[0]?.name ?? '');
  await pool.query(
    'TRUNCATE payments, order_items, orders, flash_sales, inventory, products, admin_users',
  );
}
