// Applies the SQL migrations in apps/api/drizzle that the database has not seen yet.
// Drizzle records applied migrations in drizzle.__drizzle_migrations, so running this again is a no-op.
//   npm run db:migrate -w @flashmart/api
import { baseEnv, createLogger, loadConfig } from '@flashmart/telemetry';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { createPool, databaseEnv } from './client.ts';

export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

export async function runMigrations(pool: Pool): Promise<void> {
  await migrate(drizzle({ client: pool }), { migrationsFolder: MIGRATIONS_FOLDER });
}

if (import.meta.main) {
  const config = loadConfig(baseEnv.extend(databaseEnv.shape));
  const logger = createLogger({
    service: 'api',
    env: config.APP_ENV,
    version: config.VERSION,
    level: config.LOG_LEVEL,
  });
  const pool = createPool(config, logger, 'flashmart-api-migrate');
  const started = Date.now();
  try {
    await runMigrations(pool);
    logger.info(
      { event: 'db.migrated', database: config.POSTGRES_DB, duration_ms: Date.now() - started },
      'migrations applied',
    );
  } catch (err) {
    logger.fatal({ event: 'db.migrate_failed', err }, 'migrations failed');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
