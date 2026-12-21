// PostgreSQL pool of the worker. PostgreSQL cancels any statement after 5 s (BR-P66), so a slow query
// fails the job attempt, which BullMQ retries, instead of holding a connection and a job forever.
import type { Logger } from '@flashmart/telemetry';
import { Pool, type PoolClient } from 'pg';
import type { WorkerConfig } from './config.ts';

export const STATEMENT_TIMEOUT_MS = 5_000;

export type DatabaseConfig = Pick<
  WorkerConfig,
  | 'POSTGRES_HOST'
  | 'POSTGRES_PORT'
  | 'POSTGRES_USER'
  | 'POSTGRES_PASSWORD'
  | 'POSTGRES_DB'
  | 'DB_POOL_MAX'
>;

export function createPool(
  config: DatabaseConfig,
  logger: Logger,
  applicationName = 'flashmart-worker',
): Pool {
  const pool = new Pool({
    host: config.POSTGRES_HOST,
    port: config.POSTGRES_PORT,
    user: config.POSTGRES_USER,
    password: config.POSTGRES_PASSWORD,
    database: config.POSTGRES_DB,
    max: config.DB_POOL_MAX,
    // A job waiting longer than this for a free connection fails instead of hanging.
    connectionTimeoutMillis: 5_000,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    application_name: applicationName,
  });
  // An idle client loses its connection when PostgreSQL restarts. Without a listener the
  // 'error' event would crash the process; the pool replaces the client on the next query.
  pool.on('error', (err) =>
    logger.error({ event: 'db.pool_error', err }, 'idle database client failed'),
  );
  return pool;
}

/** Runs `fn` inside BEGIN ... COMMIT on one connection, and rolls back when it throws. */
export async function inTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      broken = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
    }
    throw err;
  } finally {
    // A connection that could not roll back is closed instead of going back to the pool.
    client.release(broken);
  }
}
