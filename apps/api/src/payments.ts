// Payment callbacks from the gateway (docs/specs/payments-and-jobs.md sections 4.3, 5; TL D1, D2).
// Order of checks (BR-P23): raw body of at most 16 KiB (the route), X-Timestamp and X-Signature
// formats, |now - X-Timestamp| <= 300 s, HMAC-SHA256 of X-Timestamp + "." + raw body compared in
// constant time, and only then JSON parsing. Every signature failure answers the same 401; the
// reason goes to the log only (BR-P24).
// Callbacks are idempotent (BR-P31): gateways retry and may deliver the same result twice. The
// payment row is inserted with ON CONFLICT (provider_txn_id) DO NOTHING; when nothing is inserted,
// another delivery of the same transaction already committed, so the callback answers 200 with
// result "duplicate" and changes nothing. The UNIQUE constraint makes this hold under concurrency.
// Order status changes are conditional on pending_payment, so a late callback can never overwrite
// an order the worker has already expired (section 5.3).
import type { JobProducer } from '@flashmart/jobs';
import type { Logger } from '@flashmart/telemetry';
import { and, eq, sql } from 'drizzle-orm';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Database } from './db/client.ts';
import { orders, payments } from './db/schema.ts';
import { HttpError } from './http.ts';
import type { ApiMetrics } from './metrics.ts';

export const TIMESTAMP_HEADER = 'x-timestamp';
export const SIGNATURE_HEADER = 'x-signature';
/** Not signed: only for logs, never for decisions. */
export const ATTEMPT_HEADER = 'x-callback-attempt';
/** A callback signed longer ago (or further ahead) than this is refused (BR-P20, A-06). */
export const SIGNATURE_WINDOW_SECONDS = 300;

const TIMESTAMP_FORMAT = /^[0-9]{1,12}$/;
const SIGNATURE_PREFIX = 'sha256=';
const SIGNATURE_FORMAT = /^sha256=[0-9a-f]{64}$/;
const ATTEMPT_FORMAT = /^[0-9]{1,3}$/;
const TXN_ID_FORMAT = /^txn_[0-9a-f]{32}$/;
const MAX_AMOUNT_VND = 2_147_483_647;

export type SignatureFailure =
  'missing_header' | 'malformed_header' | 'timestamp_out_of_window' | 'signature_mismatch';

export type SignatureCheck = { ok: true } | { ok: false; reason: SignatureFailure };

export interface SignatureHeaders {
  timestamp: string | undefined;
  signature: string | undefined;
}

/**
 * Steps 2 to 4 of BR-P23. The regex of step 2 makes both buffers 32 bytes long, as timingSafeEqual
 * requires. There is no fallback: a signature of the body alone is a mismatch (BR-P24).
 */
export function verifyCallbackSignature(
  body: Buffer,
  { timestamp, signature }: SignatureHeaders,
  secret: string,
  nowSeconds: number,
): SignatureCheck {
  if (!timestamp || !signature) return { ok: false, reason: 'missing_header' };
  if (!TIMESTAMP_FORMAT.test(timestamp) || !SIGNATURE_FORMAT.test(signature)) {
    return { ok: false, reason: 'malformed_header' };
  }
  if (Math.abs(nowSeconds - Number(timestamp)) > SIGNATURE_WINDOW_SECONDS) {
    return { ok: false, reason: 'timestamp_out_of_window' };
  }
  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest();
  const received = Buffer.from(signature.slice(SIGNATURE_PREFIX.length), 'hex');
  return timingSafeEqual(expected, received)
    ? { ok: true }
    : { ok: false, reason: 'signature_mismatch' };
}

/** `PaymentCallback` of docs/specs/payment-mock-openapi.yaml. Unknown fields are dropped. */
export const callbackSchema = z.object({
  provider_txn_id: z.string().regex(TXN_ID_FORMAT),
  session_id: z.guid().transform((id) => id.toLowerCase()),
  order_id: z.guid().transform((id) => id.toLowerCase()),
  status: z.enum(['succeeded', 'failed']),
  amount_vnd: z.number().int().min(1).max(MAX_AMOUNT_VND),
  /** UTC, when the gateway recorded the outcome: flashmart_payment_confirmation_seconds starts. */
  completed_at: z.iso.datetime(),
});

export type CallbackPayload = z.output<typeof callbackSchema>;
export type CallbackResult = 'processed' | 'duplicate';

/** X-Callback-Attempt as a number when it is well formed, for the duplicate log line. */
export function attemptFrom(header: string | undefined): number | undefined {
  return header !== undefined && ATTEMPT_FORMAT.test(header) ? Number(header) : undefined;
}

/** The ids of a body that failed validation, only when they have their expected format. */
function readableIds(json: unknown): Record<string, string> {
  if (typeof json !== 'object' || json === null) return {};
  const { order_id: orderId, provider_txn_id: txnId } = json as Record<string, unknown>;
  return {
    ...(z.guid().safeParse(orderId).success ? { order_id: String(orderId).toLowerCase() } : {}),
    ...(typeof txnId === 'string' && TXN_ID_FORMAT.test(txnId) ? { provider_txn_id: txnId } : {}),
  };
}

export interface PaymentsDeps {
  db: Database;
  metrics: ApiMetrics;
  logger: Logger;
  secret: string;
  jobs: Pick<JobProducer, 'enqueueOrderPaid'>;
}

/** What the transaction decided (decision table, spec section 5.2, rows 5 to 9). */
type Outcome =
  | { kind: 'duplicate' }
  | { kind: 'amount_mismatch'; expectedVnd: number }
  | { kind: 'paid'; totalVnd: number; paidAt: Date }
  | { kind: 'payment_failed'; unitsReleased: number }
  | { kind: 'order_not_pending'; orderStatus: string };

export class Payments {
  readonly #deps: PaymentsDeps;

  constructor(deps: PaymentsDeps) {
    this.#deps = deps;
  }

  /**
   * Steps 2 to 4 of BR-P23 for the raw body. On failure counts invalid_signature and logs the
   * reason with the body size; never the signature or the body (BR-P92).
   */
  verify(body: Buffer, headers: SignatureHeaders): boolean {
    const { metrics, logger, secret } = this.#deps;
    const check = verifyCallbackSignature(body, headers, secret, Math.floor(Date.now() / 1000));
    if (check.ok) return true;
    metrics.paymentCallbacks.inc({ result: 'invalid_signature' });
    logger.warn(
      {
        event: 'payment.callback.invalid_signature',
        reason: check.reason,
        body_bytes: body.length,
      },
      'payment.callback.invalid_signature',
    );
    return false;
  }

  /** Step 5 of BR-P23 and BR-P30: parses a verified body; HttpError 400 if it is no callback. */
  parse(body: Buffer): CallbackPayload {
    let json: unknown;
    try {
      json = JSON.parse(body.toString('utf8'));
    } catch {
      json = undefined;
    }
    const parsed = callbackSchema.safeParse(json);
    if (!parsed.success) {
      this.#deps.logger.error(
        { event: 'payment.callback.rejected', reason: 'invalid_body', ...readableIds(json) },
        'payment.callback.rejected',
      );
      throw new HttpError(400, 'validation_failed', {
        problems: parsed.error.issues.map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`),
      });
    }
    return parsed.data;
  }

  /**
   * Records a verified callback (BR-P30 to BR-P37). The outcome is decided in one transaction;
   * metrics and logs follow only after it committed, and so must every other side effect.
   */
  async handle(
    payload: CallbackPayload,
    context: { attempt?: number } = {},
  ): Promise<CallbackResult> {
    const { db, metrics, logger } = this.#deps;
    const fields = { order_id: payload.order_id, provider_txn_id: payload.provider_txn_id };

    // BR-P30: an unknown order writes nothing. total_vnd never changes after checkout.
    const [order] = await metrics.timeQuery('payment_callback_order_lookup', () =>
      db.select({ totalVnd: orders.totalVnd }).from(orders).where(eq(orders.id, payload.order_id)),
    );
    if (order === undefined) {
      logger.error(
        { event: 'payment.callback.rejected', reason: 'order_not_found', ...fields },
        'payment.callback.rejected',
      );
      throw new HttpError(404, 'order_not_found');
    }

    const outcome = await db.transaction(async (tx): Promise<Outcome> => {
      // BR-P31: only the UNIQUE constraint decides what is a duplicate, also for concurrent copies.
      const inserted = await metrics.timeQuery('payment_insert', () =>
        tx
          .insert(payments)
          .values({
            orderId: payload.order_id,
            providerTxnId: payload.provider_txn_id,
            status: payload.status,
            amountVnd: payload.amount_vnd,
            raw: payload,
          })
          .onConflictDoNothing({ target: payments.providerTxnId })
          .returning({ id: payments.id }),
      );
      if (inserted.length === 0) return { kind: 'duplicate' };

      // BR-P32: keep the payment for reconciliation, leave the order alone; it expires (A-08).
      if (payload.amount_vnd !== order.totalVnd) {
        return { kind: 'amount_mismatch', expectedVnd: order.totalVnd };
      }

      const pending = and(eq(orders.id, payload.order_id), eq(orders.status, 'pending_payment'));
      if (payload.status === 'succeeded') {
        // BR-P33: paid_at comes back from the same statement, the end of the confirmation time.
        const [paid] = await metrics.timeQuery('order_mark_paid', () =>
          tx
            .update(orders)
            .set({ status: 'paid', paidAt: sql`now()` })
            .where(pending)
            .returning({ paidAt: orders.paidAt }),
        );
        if (paid?.paidAt) return { kind: 'paid', totalVnd: order.totalVnd, paidAt: paid.paidAt };
      } else {
        // BR-P34, TL D9: a failed payment closes the order and returns its stock in one transaction.
        const closed = await metrics.timeQuery('order_mark_payment_failed', () =>
          tx
            .update(orders)
            .set({ status: 'payment_failed', closedAt: sql`now()`, closeReason: 'payment_failed' })
            .where(pending)
            .returning({ id: orders.id }),
        );
        if (closed.length > 0) {
          const unitsReleased = await metrics.timeQuery('inventory_release', async () => {
            // Lock the stock rows in product order, the order checkout uses, so a release and a
            // concurrent checkout of the same products cannot deadlock.
            await tx.execute(sql`
              SELECT i.product_id
                FROM inventory AS i
                JOIN order_items AS oi ON oi.product_id = i.product_id
               WHERE oi.order_id = ${payload.order_id}
               ORDER BY i.product_id
                 FOR UPDATE OF i`);
            const released = await tx.execute<{ quantity: number }>(sql`
              UPDATE inventory AS i
                 SET available = i.available + oi.quantity, updated_at = now()
                FROM order_items AS oi
               WHERE oi.order_id = ${payload.order_id} AND i.product_id = oi.product_id
           RETURNING oi.quantity`);
            return released.rows.reduce((sum, row) => sum + row.quantity, 0);
          });
          return { kind: 'payment_failed', unitsReleased };
        }
      }

      // BR-P35, TL D2: the order left pending_payment before this callback (expired, paid or
      // payment_failed). The payment row stays, the order and the stock do not change.
      const [current] = await metrics.timeQuery('payment_callback_order_lookup', () =>
        tx.select({ status: orders.status }).from(orders).where(eq(orders.id, payload.order_id)),
      );
      return { kind: 'order_not_pending', orderStatus: current?.status ?? 'unknown' };
    });

    // After commit only (BR-P37): nothing is counted or announced for a rolled back transaction.
    if (outcome.kind === 'duplicate') {
      metrics.paymentCallbacks.inc({ result: 'duplicate' });
      logger.info(
        {
          event: 'payment.callback.duplicate',
          ...fields,
          ...(context.attempt === undefined ? {} : { attempt: context.attempt }),
        },
        'payment.callback.duplicate',
      );
      return 'duplicate';
    }
    metrics.paymentCallbacks.inc({ result: 'processed' });
    switch (outcome.kind) {
      case 'paid': {
        metrics.ordersPaid.inc();
        metrics.revenueVnd.inc(outcome.totalVnd);
        // BR-P41: paid_at of the UPDATE minus completed_at of the gateway; clock skew counts as 0.
        const confirmationMs = Math.max(
          0,
          outcome.paidAt.getTime() - Date.parse(payload.completed_at),
        );
        metrics.paymentConfirmation.observe(confirmationMs / 1000);
        logger.info(
          {
            event: 'order.paid',
            ...fields,
            amount_vnd: outcome.totalVnd,
            confirmation_ms: confirmationMs,
          },
          'order.paid',
        );
        // The order-paid job (BR-P38, TL D12): after commit, never inside the transaction (spec
        // section 5.3), and after the metrics above so a slow Redis cannot delay them. It never
        // throws: a failure is logged as job.enqueue_failed and counted.
        await this.#deps.jobs.enqueueOrderPaid(payload.order_id);
        break;
      }
      case 'payment_failed':
        metrics.ordersClosed.inc({ reason: 'payment_failed' });
        logger.info(
          { event: 'order.payment_failed', ...fields, units_released: outcome.unitsReleased },
          'order.payment_failed',
        );
        break;
      case 'amount_mismatch':
        // Money may have moved for the wrong amount: someone has to look at it (BR-P93).
        logger.error(
          {
            event: 'payment.callback.amount_mismatch',
            ...fields,
            expected_vnd: outcome.expectedVnd,
            received_vnd: payload.amount_vnd,
          },
          'payment.callback.amount_mismatch',
        );
        break;
      case 'order_not_pending':
        logger.warn(
          {
            event: 'payment.callback.order_not_pending',
            ...fields,
            payment_status: payload.status,
            order_status: outcome.orderStatus,
          },
          'payment.callback.order_not_pending',
        );
        break;
    }
    return 'processed';
  }
}
