// order-expiry (spec section 6.2, architecture.md section 5.4): close an order that is still
// pending_payment when its expiry job runs, and return its stock, in one transaction (BR-P72).
// The status condition of the UPDATE is the only guard. When the job runs a second time, or a payment
// callback committed first, the order is no longer pending: the UPDATE changes no row and the stock is
// left alone, so the stock comes back exactly once (BR-P74). There is no time condition: the delayed
// job is the clock (A-15).
import { orderExpiryJob, type JobSpec } from '@flashmart/jobs';
import type { Logger } from '@flashmart/telemetry';
import type { Queue } from 'bullmq';
import type { Pool } from 'pg';
import { inTransaction } from '../db.ts';
import type { WorkerMetrics } from '../metrics.ts';
import type { JobResult } from '../runner.ts';

export interface OrderExpiryDeps {
  pool: Pool;
  metrics: WorkerMetrics;
  logger: Logger;
}

export type ExpiryResult = 'expired' | 'not_pending' | 'order_not_found';

type Outcome = { expired: false } | { expired: true; expiresAt: Date; unitsReleased: number };

export async function expireOrder(
  { pool, metrics, logger }: OrderExpiryDeps,
  orderId: string,
): Promise<JobResult & { result: ExpiryResult }> {
  const outcome = await inTransaction(pool, async (client): Promise<Outcome> => {
    const closed = await metrics.timeQuery('order_expire', () =>
      client.query<{ expires_at: Date }>(
        `UPDATE orders
            SET status = 'expired', closed_at = now(), close_reason = 'expired'
          WHERE id = $1 AND status = 'pending_payment'
      RETURNING expires_at`,
        [orderId],
      ),
    );
    const order = closed.rows[0];
    if (order === undefined) return { expired: false };
    // Lock the stock rows in product order, the order checkout and the payment callback use, so a
    // release and a concurrent checkout of the same products cannot deadlock.
    await metrics.timeQuery('inventory_lock', () =>
      client.query(
        `SELECT i.product_id
           FROM inventory AS i
           JOIN order_items AS oi ON oi.product_id = i.product_id
          WHERE oi.order_id = $1
          ORDER BY i.product_id
            FOR UPDATE OF i`,
        [orderId],
      ),
    );
    const released = await metrics.timeQuery('inventory_release', () =>
      client.query<{ quantity: number }>(
        `UPDATE inventory AS i
            SET available = i.available + oi.quantity, updated_at = now()
           FROM order_items AS oi
          WHERE oi.order_id = $1 AND i.product_id = oi.product_id
      RETURNING oi.quantity`,
        [orderId],
      ),
    );
    return {
      expired: true,
      expiresAt: order.expires_at,
      unitsReleased: released.rows.reduce((sum, row) => sum + row.quantity, 0),
    };
  });

  // Metrics and events only after the transaction committed.
  if (outcome.expired) {
    metrics.ordersClosed.inc({ reason: 'expired' });
    logger.info(
      {
        event: 'order.expired',
        order_id: orderId,
        units_released: outcome.unitsReleased,
        lateness_ms: Date.now() - outcome.expiresAt.getTime(),
      },
      'order.expired',
    );
    return { result: 'expired' };
  }
  // Paid, payment_failed or already expired: nothing to do. No row at all usually means the local
  // database was reset while the job waited in Redis (BR-P73).
  const { rowCount } = await metrics.timeQuery('order_lookup', () =>
    pool.query('SELECT 1 FROM orders WHERE id = $1', [orderId]),
  );
  return { result: rowCount === 0 ? 'order_not_found' : 'not_pending' };
}

export interface ReconcileDeps extends OrderExpiryDeps {
  queue: Pick<Queue, 'addBulk'>;
}

/** Jobs added per Redis round trip during reconciliation. */
const RECONCILE_BATCH = 500;

/**
 * Startup reconciliation (BR-P71, TL decision D7): an `order-expiry` job for every pending order.
 * A job that still exists keeps its place (same job id, BullMQ ignores the add); a lost one, because
 * Redis lost its data or the api failed to add it, is created again, and runs at once when the order
 * is already past expires_at.
 */
export async function reconcileOrderExpiry(
  { pool, metrics, logger, queue }: ReconcileDeps,
  now: number = Date.now(),
): Promise<number> {
  const { rows } = await metrics.timeQuery('order_expiry_reconcile', () =>
    pool.query<{ id: string; expires_at: Date; request_id: string | null }>(
      `SELECT id, expires_at, request_id
         FROM orders
        WHERE status = 'pending_payment'
        ORDER BY expires_at`,
    ),
  );
  const jobs: JobSpec<'order-expiry'>[] = rows.map((row) =>
    orderExpiryJob({ id: row.id, expiresAt: row.expires_at, requestId: row.request_id }, now),
  );
  for (let start = 0; start < jobs.length; start += RECONCILE_BATCH) {
    await queue.addBulk(
      jobs
        .slice(start, start + RECONCILE_BATCH)
        .map(({ name, data, opts }) => ({ name, data, opts })),
    );
  }
  logger.info(
    { event: 'order.expiry.reconciled', pending_orders: rows.length },
    'order.expiry.reconciled',
  );
  return rows.length;
}
