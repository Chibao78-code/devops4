// PostgreSQL connection pool and the Drizzle database object.
import type { Logger } from '@flashmart/telemetry';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { z } from 'zod';
import * as schema from './schema.ts';

export type Database = NodePgDatabase<typeof schema>;

/** Connection settings. The defaults match deploy/compose/compose.yaml and .env.example. */
export const databaseEnv = z.object({
  POSTGRES_HOST: z.string().min(1).default('127.0.0.1'),
  POSTGRES_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  POSTGRES_USER: z.string().min(1).default('flashmart'),
  POSTGRES_PASSWORD: z.string().min(1),
  POSTGRES_DB: z.string().min(1).default('flashmart'),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
});

export type DatabaseConfig = z.output<typeof databaseEnv>;

/** Server-side limit of one SQL statement on api connections (D75). */
export const API_STATEMENT_TIMEOUT_MS = 30_000;

/** How long a request waits for a free pooled connection before it fails with 503 (D80). */
export const POOL_ACQUIRE_TIMEOUT_MS = 5_000;

export function createPool(
  config: DatabaseConfig,
  logger: Logger,
  applicationName: string,
  options: { acquireTimeoutMs?: number } = {},
): Pool {
  const pool = new Pool({
    host: config.POSTGRES_HOST,
    port: config.POSTGRES_PORT,
    user: config.POSTGRES_USER,
    password: config.POSTGRES_PASSWORD,
    database: config.POSTGRES_DB,
    max: config.DB_POOL_MAX,
    // A request waiting longer than this for a free connection fails instead of hanging.
    connectionTimeoutMillis: options.acquireTimeoutMs ?? POOL_ACQUIRE_TIMEOUT_MS,
    // Safety net against a runaway or stuck query holding a pooled connection forever (D75). Far above
    // the checkout SLO and the lock waits GD-1 is meant to show, so the game day still sees latency.
    statement_timeout: API_STATEMENT_TIMEOUT_MS,
    application_name: applicationName,
  });
  // An idle client loses its connection when PostgreSQL restarts. Without a listener the
  // 'error' event would crash the process; the pool replaces the client on the next query.
  pool.on('error', (err) =>
    logger.error({ event: 'db.pool_error', err }, 'idle database client failed'),
  );
  return pool;
}

export function createDatabase(pool: Pool): Database {
  return drizzle({ client: pool, schema });
}
