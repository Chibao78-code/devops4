// api configuration from environment variables (.env locally, SSM Parameter Store on AWS).
import { baseEnv } from '@flashmart/telemetry';
import { z } from 'zod';
import { databaseEnv } from './db/client.ts';

const port = z.coerce.number().int().min(1).max(65535);

export const apiEnv = baseEnv.extend({
  ...databaseEnv.shape,
  PORT: port.default(4000),
  /** /metrics, /healthz, /readyz (architecture.md section 3.4). */
  INTERNAL_PORT: port.default(9402),
  REDIS_URL: z.url().default('redis://127.0.0.1:6379'),
  /** payment-mock app port, called directly (not through Caddy). */
  PAYMENT_BASE_URL: z.url().default('http://127.0.0.1:4002'),
  /** 10 s on purpose in version 1; game day GD-2 shows why it is too long. */
  PAYMENT_TIMEOUT_MS: z.coerce.number().int().min(1).default(10_000),
  /** Shared with payment-mock; verifies X-Signature of payment callbacks. */
  PAYMENT_HMAC_SECRET: z.string().min(32),
});

export type ApiConfig = z.output<typeof apiEnv>;
