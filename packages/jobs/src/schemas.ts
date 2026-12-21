// Job payloads (docs/specs/payments-and-jobs.md sections 6.2 to 6.6). The worker validates every
// payload when a job starts and fails it without retry when it does not match (BR-P61). The builders
// in jobs.ts validate too, so a bad payload fails where it is made instead of in the worker.
import { z } from 'zod';
import type { QueueName } from './queues.ts';

/** The rule every service applies to `x-request-id` (telemetry requestIdFrom). */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

// z.guid() accepts any 8-4-4-4-12 hex id, like the api's validation of product and order ids.
const id = z.guid();
const requestId = z.string().regex(REQUEST_ID_PATTERN);

/** `order-expiry` (section 6.2) and `order-paid` (section 6.3). */
export const orderJobSchema = z.object({
  order_id: id,
  /** The order request's id, so the job's log lines join the request's (BR-P64). */
  request_id: requestId.optional(),
});

export const EMAIL_KINDS = ['order_confirmation'] as const;
export const MAX_EMAIL_SUBJECT_LENGTH = 200;
export const MAX_EMAIL_TEXT_LENGTH = 10_000;

/** `email` (section 6.4). `to`, `subject` and `text` are never logged (BR-P92). */
export const emailJobSchema = z.object({
  kind: z.enum(EMAIL_KINDS),
  order_id: id,
  request_id: requestId.optional(),
  /** `<order-confirmation-{order_id}@flashmart.test>`, sent as the Message-ID header. */
  message_id: z.string().regex(/^<[^<>\s@]+@[^<>\s@]+>$/),
  to: z.email(),
  subject: z.string().min(1).max(MAX_EMAIL_SUBJECT_LENGTH),
  text: z.string().min(1).max(MAX_EMAIL_TEXT_LENGTH),
});

export const CDN_INVALIDATION_REASONS = ['product_updated', 'flash_sale', 'manual'] as const;

/** `cdn-invalidation` (section 6.5). */
export const cdnInvalidationJobSchema = z.object({
  product_id: id,
  reason: z.enum(CDN_INVALIDATION_REASONS),
  /** When the api committed the change; the worker logs `lag_ms` from it. */
  requested_at: z.iso.datetime({ offset: true }),
  request_id: requestId.optional(),
});

/** `business-metrics` (section 6.6): the scheduler's jobs carry `{}`. */
export const businessMetricsJobSchema = z.object({});

export const JOB_SCHEMAS = {
  'order-expiry': orderJobSchema,
  'order-paid': orderJobSchema,
  email: emailJobSchema,
  'cdn-invalidation': cdnInvalidationJobSchema,
  'business-metrics': businessMetricsJobSchema,
} as const satisfies Record<QueueName, z.ZodType>;

export type OrderJob = z.output<typeof orderJobSchema>;
export type EmailJob = z.output<typeof emailJobSchema>;
export type EmailKind = (typeof EMAIL_KINDS)[number];
export type CdnInvalidationJob = z.output<typeof cdnInvalidationJobSchema>;
export type CdnInvalidationReason = (typeof CDN_INVALIDATION_REASONS)[number];
export type JobPayload<Q extends QueueName> = z.output<(typeof JOB_SCHEMAS)[Q]>;
