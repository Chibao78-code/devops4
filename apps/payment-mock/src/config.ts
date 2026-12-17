import { baseEnv } from '@flashmart/telemetry';
import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65535);

export const paymentMockEnv = baseEnv.extend({
  PORT: port.default(4002),
  /** /metrics, /healthz, /readyz, /internal/chaos (architecture.md section 3.4). */
  INTERNAL_PORT: port.default(9404),
  /** Shared with the api, which verifies X-Signature. */
  PAYMENT_HMAC_SECRET: z.string().min(32),
  CALLBACK_URL: z.url().default('http://127.0.0.1:4000/api/payments/callback'),
  CALLBACK_TIMEOUT_MS: z.coerce.number().int().min(1).default(5_000),
  CALLBACK_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  /** Retry n waits base * 2^(n-1): 1 s, 2 s, 4 s, 8 s by default. */
  CALLBACK_RETRY_BASE_MS: z.coerce.number().int().min(1).default(1_000),
});

export type PaymentMockConfig = z.output<typeof paymentMockEnv>;
