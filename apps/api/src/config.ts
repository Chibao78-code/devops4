// api configuration from environment variables (.env locally, SSM Parameter Store on AWS).
import { baseEnv } from '@flashmart/telemetry';
import { z } from 'zod';
import { CHAOS_VARIANTS } from './chaos-variant.ts';
import { CLIENT_IP_HEADERS, DEFAULT_TRUSTED_PROXY_CIDRS, parseCidrList } from './client-ip.ts';
import { databaseEnv } from './db/client.ts';

const port = z.coerce.number().int().min(1).max(65535);
const count = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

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

  // Admin and rate limits: docs/specs/S1-08-admin-rate-limit-audit.md section 2.1.
  /** HMAC key of the admin JWT (HS256, TL decision D16). Changing it logs every admin out. */
  JWT_SECRET: z.string().min(32),
  /** Length of every fixed window, in seconds (BR-A22). */
  RATE_LIMIT_WINDOW_SECONDS: count(1, 3_600).default(60),
  /** POST /api/orders per customer_ref per window (BR-A23). */
  RATE_LIMIT_ORDERS_PER_CUSTOMER: count(1, 100_000).default(10),
  /** POST /api/orders per client IP per window: wide, since every k6 VU shares one IP (BR-A27). */
  RATE_LIMIT_ORDERS_PER_IP: count(1, 1_000_000).default(1_200),
  /** POST /api/admin/login per client IP per window (BR-A24). */
  RATE_LIMIT_LOGIN_PER_IP: count(1, 1_000).default(5),
  /** Connection addresses allowed to report the client IP: Caddy (BR-A20, gateway BR-G22). */
  TRUSTED_PROXY_CIDRS: z
    .string()
    .default(DEFAULT_TRUSTED_PROXY_CIDRS)
    .transform((text, ctx) => {
      const cidrs = parseCidrList(text);
      if (cidrs === undefined) {
        ctx.addIssue({
          code: 'custom',
          message: 'expected comma-separated CIDRs such as 10.89.0.10/32,::1/128',
        });
        return z.NEVER;
      }
      return cidrs;
    }),
  /** The one header that carries the client IP behind a trusted proxy; staging: cloudfront-viewer-address. */
  CLIENT_IP_HEADER: z.enum(CLIENT_IP_HEADERS).default('x-forwarded-for'),
  /** Set by the game day images only (build argument, src/chaos-variant.ts); unset everywhere else. */
  CHAOS_VARIANT: z.enum(CHAOS_VARIANTS).optional(),
  /** GD-1 action item: Redis stock pre-check before checkout (src/stock-gate.ts). Off by default. */
  STOCK_GATE_ENABLED: z.stringbool().default(false),
  /** How long a gate count lives before it is seeded again from inventory.available. */
  STOCK_GATE_TTL_SECONDS: count(1, 3_600).default(30),
});

export type ApiConfig = z.output<typeof apiEnv>;
