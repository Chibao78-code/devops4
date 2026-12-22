// Worker configuration from environment variables (.env locally, SSM Parameter Store on AWS).
import { baseEnv, tracingEnv } from '@flashmart/telemetry';
import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65535);

export const CDN_INVALIDATION_MODES = ['log', 'cloudfront'] as const;
export type CdnInvalidationMode = (typeof CDN_INVALIDATION_MODES)[number];

/** Shared with web, which checks it on POST /internal/revalidate (TL decision D15). */
export const MIN_REVALIDATE_TOKEN_LENGTH = 16;

export const workerEnv = baseEnv
  .extend({
    ...tracingEnv,
    // The same variables and defaults as the api (apps/api/src/db/client.ts).
    POSTGRES_HOST: z.string().min(1).default('127.0.0.1'),
    POSTGRES_PORT: port.default(5432),
    POSTGRES_USER: z.string().min(1).default('flashmart'),
    POSTGRES_PASSWORD: z.string().min(1),
    POSTGRES_DB: z.string().min(1).default('flashmart'),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    /** /metrics, /healthz, /readyz (architecture.md section 7.5). */
    INTERNAL_PORT: port.default(9403),
    /** BullMQ keys live in the same Redis as the api cache (architecture.md section 6). */
    REDIS_URL: z.url().default('redis://127.0.0.1:6379'),
    /** Mailpit, without authentication or TLS (BR-P80, D13). */
    SMTP_HOST: z.string().min(1).default('127.0.0.1'),
    SMTP_PORT: port.default(1025),
    /** Fixed recipient: orders have no customer e-mail (BR-P79, I-04). */
    EMAIL_TO: z.email().default('customer@flashmart.test'),
    EMAIL_FROM: z.string().min(1).default('FlashMart <no-reply@flashmart.test>'),
    /** web's internal port, never through Caddy (BR-P84, D15). */
    WEB_REVALIDATE_URL: z.url().default('http://127.0.0.1:9401/internal/revalidate'),
    REVALIDATE_TOKEN: z.string().min(MIN_REVALIDATE_TOKEN_LENGTH),
    /** `log` locally, `cloudfront` on staging (BR-P85, D14). */
    CDN_INVALIDATION_MODE: z.enum(CDN_INVALIDATION_MODES).default('log'),
    CLOUDFRONT_DISTRIBUTION_ID: z
      .string()
      .regex(/^[A-Z0-9]{1,128}$/)
      .optional(),
  })
  .refine(
    (env) =>
      env.CDN_INVALIDATION_MODE !== 'cloudfront' || env.CLOUDFRONT_DISTRIBUTION_ID !== undefined,
    {
      message: 'required when CDN_INVALIDATION_MODE=cloudfront',
      path: ['CLOUDFRONT_DISTRIBUTION_ID'],
    },
  );

export type WorkerConfig = z.output<typeof workerEnv>;
