// freshness-exporter configuration (plan S5-11, architecture.md sections 5.5 and 9.6).
import { baseEnv } from '@flashmart/telemetry';
import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65535);
const baseUrl = z.url({ protocol: /^https?$/ }).transform((url) => url.replace(/\/+$/, ''));

// The exporter has no chaos switch: the chaos variables of baseEnv are not read.
export const freshnessEnv = baseEnv
  .omit({ CHAOS_ENABLED: true, CHAOS_TOKEN: true })
  .extend({
    /** /metrics, /healthz, /readyz (architecture.md section 3.4). The exporter has no app port. */
    INTERNAL_PORT: port.default(9405),
    /** The copy buyers get: CloudFront on staging (https://<domain>), Caddy locally. */
    FRESHNESS_CDN_BASE_URL: baseUrl.default('http://127.0.0.1:8080'),
    /** The api itself, not through the CDN: on staging the private address of the staging host, port 4000. */
    FRESHNESS_ORIGIN_BASE_URL: baseUrl.default('http://127.0.0.1:4000'),
    /** Seconds between two comparisons; also the resolution of flashmart_cdn_stale_seconds. */
    FRESHNESS_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(3600).default(30),
    /** Timeout of one request, headers and body. */
    FRESHNESS_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
    /**
     * The product of object `product_flash`. Unset: the product of the running or next flash sale in
     * the origin list, otherwise the first product of that list.
     */
    FRESHNESS_PRODUCT_ID: z
      .guid()
      .transform((id) => id.toLowerCase())
      .optional(),
  })
  .refine((env) => env.FRESHNESS_TIMEOUT_MS < env.FRESHNESS_INTERVAL_SECONDS * 1000, {
    message: 'must be shorter than FRESHNESS_INTERVAL_SECONDS',
    path: ['FRESHNESS_TIMEOUT_MS'],
  });

export type FreshnessConfig = z.output<typeof freshnessEnv>;
