import type { NextConfig } from 'next';
import { fileURLToPath } from 'node:url';

const config: NextConfig = {
  // server.js plus the traced node_modules only, for the Docker image (TL decisions D19, D21).
  output: 'standalone',
  // The monorepo root, so the trace includes packages/telemetry and the hoisted node_modules.
  outputFileTracingRoot: fileURLToPath(new URL('../../', import.meta.url)),
  poweredByHeader: false,
  // @flashmart/telemetry exports TypeScript sources (docs/specs/S1-09-web.md I-04).
  transpilePackages: ['@flashmart/telemetry'],
  // ISR pages get stale-while-revalidate = expireTime - revalidate: 60 s for the product page
  // (revalidate 600), as in architecture.md section 6 (BR-W81, A-07).
  expireTime: 660,
  // next dev would otherwise write apps/web/AGENTS.md; the rules of this repo live in /AGENTS.md.
  agentRules: false,
  experimental: { agentUpgrade: false },
  headers() {
    // Never Cache-Control of a page here: these headers follow the path, not the status, so they
    // would also stick to an error page that a CDN must not keep (BR-W82).
    return Promise.resolve([
      {
        source: '/images/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=86400' }],
      },
      {
        source: '/admin',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
    ]);
  },
};

export default config;
