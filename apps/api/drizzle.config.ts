// drizzle-kit settings. `npm run db:generate -w @flashmart/api` writes a new SQL migration to ./drizzle
// from the difference between src/db/schema.ts and the last snapshot. It does not connect to a database.
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
});
