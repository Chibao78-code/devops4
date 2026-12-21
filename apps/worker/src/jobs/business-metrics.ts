// business-metrics (spec section 6.6): every 30 s, two read-only queries set the business gauges.
//   flashmart_inventory_available_units{sku}  inventory.available
//   flashmart_inventory_oversold_units{sku}   max(0, sold - initial), sold = units of pending and paid
//                                             orders. It also catches GD-3's lost update, where two
//                                             checkouts both read 1 and write 0: available never goes
//                                             negative, but 2 units were sold.
//   flashmart_orders_pending_stuck            pending orders created more than 20 minutes ago (A-21)
// Both queries run before any gauge changes: when one fails, the gauges keep their last values and
// the job fails (no retry, the next run replaces it).
import type { Pool } from 'pg';
import type { WorkerMetrics } from '../metrics.ts';
import type { JobResult } from '../runner.ts';

export const STUCK_AFTER_MINUTES = 20;

export interface BusinessMetricsDeps {
  pool: Pool;
  metrics: WorkerMetrics;
}

export async function refreshBusinessMetrics({
  pool,
  metrics,
}: BusinessMetricsDeps): Promise<JobResult> {
  const inventory = await metrics.timeQuery('business_metrics_inventory', () =>
    pool.query<{ sku: string; available: number; initial: number; sold: number }>(
      `SELECT p.sku, i.available, i.initial,
              COALESCE(SUM(oi.quantity) FILTER (WHERE o.status IN ('pending_payment', 'paid')), 0)::int
                AS sold
         FROM products AS p
         JOIN inventory AS i ON i.product_id = p.id
         LEFT JOIN order_items AS oi ON oi.product_id = p.id
         LEFT JOIN orders AS o ON o.id = oi.order_id
        GROUP BY p.sku, i.available, i.initial`,
    ),
  );
  const stuck = await metrics.timeQuery('business_metrics_stuck_orders', () =>
    pool.query<{ stuck: number }>(
      `SELECT count(*)::int AS stuck
         FROM orders
        WHERE status = 'pending_payment'
          AND created_at < now() - make_interval(mins => $1)`,
      [STUCK_AFTER_MINUTES],
    ),
  );

  // Reset first: a product that disappeared (local database reset) must not keep an old series.
  metrics.inventoryAvailable.reset();
  metrics.inventoryOversold.reset();
  for (const row of inventory.rows) {
    metrics.inventoryAvailable.set({ sku: row.sku }, row.available);
    metrics.inventoryOversold.set({ sku: row.sku }, Math.max(0, row.sold - row.initial));
  }
  metrics.ordersPendingStuck.set(stuck.rows[0]?.stuck ?? 0);
  return { result: 'refreshed' };
}
