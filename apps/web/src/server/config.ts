// web configuration from environment variables (docs/specs/S1-09-web.md section 2.1). It is read
// when the server starts, never during `next build`, so building an image needs no secret.
import { baseEnv } from '@flashmart/telemetry';
import { z } from 'zod';
import { MIN_REVALIDATE_TOKEN_LENGTH } from '../lib/revalidate.ts';

const port = z.coerce.number().int().min(1).max(65535);

export const webEnv = baseEnv.extend({
  /** App port. The Next.js server reads it too and sets it to the port it really listens on. */
  PORT: port.default(3000),
  /** /metrics, /healthz, /readyz and POST /internal/revalidate (architecture.md section 3.4). */
  INTERNAL_PORT: port.default(9401),
  /** api app port for server-side rendering, not through Caddy. Compose: http://api:4000 */
  API_INTERNAL_URL: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:4000'),
  /** Timeout of one api call while rendering a page. */
  API_TIMEOUT_MS: z.coerce.number().int().min(500).max(10_000).default(3_000),
  /** Shared with the worker (BR-P84). Required everywhere, local included (TL decision D29). */
  REVALIDATE_TOKEN: z.string().min(MIN_REVALIDATE_TOKEN_LENGTH),
  /**
   * Any non-empty value (the Dockerfile sets `true`) tells Next.js to leave SIGTERM and SIGINT alone,
   * and web handles them instead: /readyz turns 503 and running requests get 20 s (BR-W72). Next.js
   * only checks that the variable is set, so web does the same.
   */
  NEXT_MANUAL_SIG_HANDLE: z.string().optional(),
});

export type WebConfig = z.output<typeof webEnv>;
