// Job ids and job builders (docs/specs/payments-and-jobs.md sections 6.1 to 6.5). A builder returns
// the arguments of Queue.add: a validated payload, the job id of the spec and the options of the queue.
// The api and the worker build their jobs here, so a job looks the same whoever creates it.
import type { JobsOptions } from 'bullmq';
import { JOB_OPTIONS } from './options.ts';
import { QUEUE, type QueueName } from './queues.ts';
import {
  cdnInvalidationJobSchema,
  emailJobSchema,
  orderJobSchema,
  REQUEST_ID_PATTERN,
  type CdnInvalidationReason,
  type JobPayload,
} from './schemas.ts';

export interface JobSpec<Q extends QueueName> {
  queue: Q;
  /** Job name. A queue holds one kind of job, so the name is the queue name. */
  name: Q;
  data: JobPayload<Q>;
  opts: JobsOptions;
}

/**
 * BullMQ rejects a custom job id that contains ':' or is an integer (BR-P62). This is stricter: an id
 * made only of digits is refused too.
 */
export function isValidCustomJobId(jobId: string): boolean {
  return jobId.length > 0 && !jobId.includes(':') && !/^\d+$/.test(jobId);
}

/** One expiry job per order: adding it again while it is kept does nothing (BR-P70, BR-P71). */
export const orderExpiryJobId = (orderId: string): string => orderId;
export const orderPaidJobId = (orderId: string): string => orderId;
/** One confirmation per order: a second `order-paid` run cannot queue a second e-mail (BR-P77). */
export const confirmationEmailJobId = (orderId: string): string => `order-confirmation-${orderId}`;
export const confirmationMessageId = (orderId: string): string =>
  `<order-confirmation-${orderId}@flashmart.test>`;

/** The request id when it may be carried in a payload, otherwise undefined. */
export function payloadRequestId(requestId: string | null | undefined): string | undefined {
  return typeof requestId === 'string' && REQUEST_ID_PATTERN.test(requestId)
    ? requestId
    : undefined;
}

/** `{ request_id }` when there is one to carry, so payloads never hold `request_id: undefined`. */
function requestIdField(requestId: string | null | undefined): { request_id?: string } {
  const value = payloadRequestId(requestId);
  return value === undefined ? {} : { request_id: value };
}

function delayUntil(at: Date, now: number): number {
  const time = at.getTime();
  if (!Number.isFinite(time)) throw new RangeError('invalid date');
  return Math.max(0, time - now);
}

/** `order-expiry`: runs at `expires_at`, or at once when the order is already past it (BR-P70). */
export function orderExpiryJob(
  order: { id: string; expiresAt: Date; requestId?: string | null },
  now: number = Date.now(),
): JobSpec<'order-expiry'> {
  const data = orderJobSchema.parse({
    order_id: order.id,
    ...requestIdField(order.requestId),
  });
  return {
    queue: QUEUE.orderExpiry,
    name: QUEUE.orderExpiry,
    data,
    opts: {
      ...JOB_OPTIONS['order-expiry'],
      jobId: orderExpiryJobId(data.order_id),
      delay: delayUntil(order.expiresAt, now),
    },
  };
}

/** `order-paid`: runs at once after the order became paid (BR-P38). */
export function orderPaidJob(order: {
  id: string;
  requestId?: string | null;
}): JobSpec<'order-paid'> {
  const data = orderJobSchema.parse({
    order_id: order.id,
    ...requestIdField(order.requestId),
  });
  return {
    queue: QUEUE.orderPaid,
    name: QUEUE.orderPaid,
    data,
    opts: { ...JOB_OPTIONS['order-paid'], jobId: orderPaidJobId(data.order_id) },
  };
}

/** `email` with the order confirmation composed by the `order-paid` job (BR-P77). */
export function confirmationEmailJob(email: {
  orderId: string;
  to: string;
  subject: string;
  text: string;
  requestId?: string | null;
}): JobSpec<'email'> {
  const data = emailJobSchema.parse({
    kind: 'order_confirmation',
    order_id: email.orderId,
    ...requestIdField(email.requestId),
    message_id: confirmationMessageId(email.orderId),
    to: email.to,
    subject: email.subject,
    text: email.text,
  });
  return {
    queue: QUEUE.email,
    name: QUEUE.email,
    data,
    opts: { ...JOB_OPTIONS.email, jobId: confirmationEmailJobId(data.order_id) },
  };
}

/**
 * `cdn-invalidation`: one job per change, with a BullMQ-generated id (BR-P83). `runAt` delays the job,
 * for the start and end of a flash sale (TL decision D5); pass the same time as `requestedAt` there,
 * so `lag_ms` counts from the moment the shown price changed.
 */
export function cdnInvalidationJob(
  change: {
    productId: string;
    reason: CdnInvalidationReason;
    requestedAt: Date;
    runAt?: Date;
    requestId?: string | null;
  },
  now: number = Date.now(),
): JobSpec<'cdn-invalidation'> {
  const data = cdnInvalidationJobSchema.parse({
    product_id: change.productId,
    reason: change.reason,
    requested_at: change.requestedAt.toISOString(),
    ...requestIdField(change.requestId),
  });
  return {
    queue: QUEUE.cdnInvalidation,
    name: QUEUE.cdnInvalidation,
    data,
    opts: {
      ...JOB_OPTIONS['cdn-invalidation'],
      ...(change.runAt === undefined ? {} : { delay: delayUntil(change.runAt, now) }),
    },
  };
}
