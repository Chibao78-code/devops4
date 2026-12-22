// payment-mock configuration (docs/specs/payments-and-jobs.md section 3.1).
import { baseEnv, tracingEnv } from '@flashmart/telemetry';
import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65535);
const milliseconds = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

export const paymentMockEnv = baseEnv
  .extend({
    ...tracingEnv,
    PORT: port.default(4002),
    /** /metrics, /healthz, /readyz, /internal/chaos (architecture.md section 3.4). */
    INTERNAL_PORT: port.default(9404),
    /** Shared with the api, which verifies X-Signature (BR-P22). */
    PAYMENT_HMAC_SECRET: z.string().min(32),
    /** In Compose: http://api:4000/api/payments/callback (straight to the api, not through Caddy). */
    API_CALLBACK_URL: z
      .url({ protocol: /^https?$/ })
      .default('http://127.0.0.1:4000/api/payments/callback'),
    /** Wait between completing a session and the first callback attempt (BR-P10). */
    PAYMENT_CALLBACK_DELAY_MS: milliseconds(0, 60_000).default(1_000),
    /** Timeout of one attempt (BR-P12). */
    PAYMENT_CALLBACK_TIMEOUT_MS: milliseconds(1_000, 30_000).default(5_000),
    /** Total attempts, the first one included (BR-P14). */
    PAYMENT_CALLBACK_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(8),
    /** Wait before attempt n+1 = min(BASE * 2^(n-1), MAX): 2, 4, 8 ... 64, 120 s by default. */
    PAYMENT_CALLBACK_BACKOFF_BASE_MS: milliseconds(100, 60_000).default(2_000),
    PAYMENT_CALLBACK_BACKOFF_MAX_MS: milliseconds(100, 600_000).default(120_000),
  })
  .refine((env) => env.PAYMENT_CALLBACK_BACKOFF_MAX_MS >= env.PAYMENT_CALLBACK_BACKOFF_BASE_MS, {
    message: 'must be at least PAYMENT_CALLBACK_BACKOFF_BASE_MS',
    path: ['PAYMENT_CALLBACK_BACKOFF_MAX_MS'],
  });

export type PaymentMockConfig = z.output<typeof paymentMockEnv>;
