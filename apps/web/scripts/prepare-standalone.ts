// Copies public/ and .next/static/ next to the standalone server.js after `next build`: the server
// serves them from there but Next.js does not copy them (next/dist/docs/app/api-reference/config/
// next-config-js/output.md). The Dockerfile does the same with COPY. Prints the path of server.js.
//   node apps/web/scripts/prepare-standalone.ts
import { cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const WEB_DIR = fileURLToPath(new URL('..', import.meta.url));

/** Path of the standalone server.js of apps/web, ready to run with `node`. */
export function prepareStandalone(webDir: string = WEB_DIR): string {
  // outputFileTracingRoot is the repository root, so the app sits at apps/web inside standalone/.
  const appDir = join(webDir, '.next', 'standalone', 'apps', 'web');
  const server = join(appDir, 'server.js');
  if (!existsSync(server)) {
    throw new Error(`${server} is missing: run "npm run build -w @flashmart/web" first`);
  }
  cpSync(join(webDir, 'public'), join(appDir, 'public'), { recursive: true });
  cpSync(join(webDir, '.next', 'static'), join(appDir, '.next', 'static'), { recursive: true });
  return server;
}

if (import.meta.main) {
  console.log(prepareStandalone());
}
