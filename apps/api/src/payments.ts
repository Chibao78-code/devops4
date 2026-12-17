// Payment callbacks from the gateway (architecture.md section 5.3).
// The api trusts a callback only when X-Signature is the HMAC-SHA256 of the exact raw body with the
// shared PAYMENT_HMAC_SECRET. Order status changes are conditional on the current status, so a late
// callback can never overwrite an order the worker has already expired.
// Callbacks are idempotent (S1-06): gateways retry and may deliver the same result twice. The
// payment row is inserted with ON CONFLICT (provider_txn_id) DO NOTHING; when nothing is inserted,
// another delivery of the same transaction already committed, so the callback answers 200 with
// result "duplicate" and changes nothing. The UNIQUE constraint makes this hold under concurrency.
import type { Logger } from '@flashmart/telemetry';
import { and, eq, sql } from 'drizzle-orm';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Database } from './db/client.ts';
import { orders, payments } from './db/schema.ts';
import { HttpError } from './http.ts';
import type { ApiMetrics } from './metrics.ts';

export const SIGNATURE_HEADER = 'x-signature';

/** Constant-time check of a hex HMAC-SHA256 signature over the raw request body. */
export function verifySignature(
  body: Buffer,
  signature: string | undefined,
  secret: string,
): boolean {
  if (signature === undefined || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

export const callbackSchema = z.object({
  provider_txn_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  session_id: z.string().min(1).max(128),
  order_id: z.guid().transform((id) => id.toLowerCase()),
  amount_vnd: z.number().int().positive(),
  status: z.enum(['succeeded', 'failed']),
  occurred_at: z.iso.datetime(),
});

export type CallbackPayload = z.output<typeof callbackSchema>;
export type CallbackResult = 'processed' | 'duplicate';

export interface PaymentsDeps {
  db: Database;
  metrics: ApiMetrics;
  logger: Logger;
  secret: string;
}

type Outcome =
  | { kind: 'paid'; totalVnd: number }
  | { kind: 'failed' }
  | { kind: 'duplicate' }
  | { kind: 'ignored'; reason: 'order_not_pending' | 'amount_mismatch'; orderStatus: string };

export class Payments {
  readonly #deps: PaymentsDeps;

  constructor(deps: PaymentsDeps) {
    this.#deps = deps;
  }

  /** Throws HttpError 401 for a missing or wrong signature, 400 for a malformed body. */
  parseSignedCallback(body: Buffer, signature: string | undefined): CallbackPayload {
    const { metrics, logger, secret } = this.#deps;
    if (!verifySignature(body, signature, secret)) {
      metrics.paymentCallbacks.inc({ result: 'invalid_signature' });
      logger.warn(
        { event: 'payment.callback.invalid_signature', signature_present: signature !== undefined },
        'payment callback with an invalid signature',
      );
      throw new HttpError(401, 'invalid_signature');
    }
    let json: unknown;
    try {
      json = JSON.parse(body.toString('utf8'));
    } catch {
      throw new HttpError(400, 'invalid_json');
    }
    const parsed = callbackSchema.safeParse(json);
    if (!parsed.success) {
      logger.error({ event: 'payment.callback.invalid' }, 'signed payment callback is malformed');
      throw new HttpError(400, 'invalid_callback');
    }
    return parsed.data;
  }

  async handle(payload: CallbackPayload): Promise<CallbackResult> {
    const { db, metrics, logger } = this.#deps;
    const fields = { order_id: payload.order_id, provider_txn_id: payload.provider_txn_id };

    const outcome = await db.transaction(async (tx): Promise<Outcome> => {
      const [order] = await metrics.timeQuery('lock_order', () =>
        tx
          .select({ status: orders.status, totalVnd: orders.totalVnd })
          .from(orders)
          .where(eq(orders.id, payload.order_id))
          .for('update'),
      );
      if (order === undefined) {
        throw new HttpError(404, 'order_not_found');
      }
      const inserted = await metrics.timeQuery('insert_payment', () =>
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
      if (inserted.length === 0) {
        return { kind: 'duplicate' };
      }
      if (order.status !== 'pending_payment') {
        return { kind: 'ignored', reason: 'order_not_pending', orderStatus: order.status };
      }
      if (payload.status === 'succeeded') {
        if (payload.amount_vnd !== order.totalVnd) {
          return { kind: 'ignored', reason: 'amount_mismatch', orderStatus: order.status };
        }
        await metrics.timeQuery('mark_order_paid', () =>
          tx
            .update(orders)
            .set({ status: 'paid', paidAt: sql`now()` })
            .where(and(eq(orders.id, payload.order_id), eq(orders.status, 'pending_payment'))),
        );
        return { kind: 'paid', totalVnd: order.totalVnd };
      }
      await metrics.timeQuery('mark_order_payment_failed', () =>
        tx
          .update(orders)
          .set({ status: 'payment_failed', closedAt: sql`now()`, closeReason: 'payment_failed' })
          .where(and(eq(orders.id, payload.order_id), eq(orders.status, 'pending_payment'))),
      );
      // Lock the stock rows in product order, the order checkout uses, so a release and a
      // concurrent checkout of the same products cannot deadlock.
      await metrics.timeQuery('lock_order_stock', () =>
        tx.execute(sql`
          SELECT i.product_id
            FROM inventory AS i
            JOIN order_items AS oi ON oi.product_id = i.product_id
           WHERE oi.order_id = ${payload.order_id}
           ORDER BY i.product_id
             FOR UPDATE OF i`),
      );
      await metrics.timeQuery('release_stock', () =>
        tx.execute(sql`
          UPDATE inventory AS i
             SET available = i.available + oi.quantity, updated_at = now()
            FROM order_items AS oi
           WHERE oi.order_id = ${payload.order_id} AND i.product_id = oi.product_id`),
      );
      return { kind: 'failed' };
    });

    // Metrics and events only after the transaction committed.
    if (outcome.kind === 'duplicate') {
      metrics.paymentCallbacks.inc({ result: 'duplicate' });
      logger.info(
        { event: 'payment.callback.duplicate', ...fields },
        'duplicate payment callback ignored',
      );
      return 'duplicate';
    }
    metrics.paymentCallbacks.inc({ result: 'processed' });
    if (outcome.kind === 'paid') {
      metrics.ordersPaid.inc();
      metrics.revenueVnd.inc(outcome.totalVnd);
      const seconds = Math.max(0, (Date.now() - Date.parse(payload.occurred_at)) / 1000);
      metrics.paymentConfirmation.observe(seconds);
      logger.info(
        {
          event: 'order.paid',
          ...fields,
          total_vnd: outcome.totalVnd,
          confirmation_seconds: seconds,
        },
        'order.paid',
      );
    } else if (outcome.kind === 'failed') {
      metrics.ordersClosed.inc({ reason: 'payment_failed' });
      logger.info({ event: 'order.payment_failed', ...fields }, 'order.payment_failed');
    } else {
      // Money may have moved for an order that cannot take it: someone has to refund it.
      logger.warn(
        { event: `payment.${outcome.reason}`, ...fields, order_status: outcome.orderStatus },
        'payment recorded but the order was not changed',
      );
    }
    return 'processed';
  }
}
