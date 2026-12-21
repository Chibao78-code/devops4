// Orders written straight into the test database, the way the api's checkout leaves them: stock
// reserved with the conditional UPDATE and the order inserted in one transaction (S1-04).
import type { Pool } from 'pg';
import { inTransaction } from '../../src/db.ts';

export interface TestOrder {
  productId: string;
  quantity: number;
  status?: 'pending_payment' | 'paid' | 'expired' | 'payment_failed';
  /** expires_at = now + this (negative: already past). Default 15 minutes. */
  expiresInMs?: number;
  /** created_at = now - this. Default 0. */
  createdAgoMs?: number;
  unitPriceVnd?: number;
  requestId?: string;
}

export interface PlacedTestOrder {
  id: string;
  expiresAt: Date;
}

export async function placeOrder(pool: Pool, order: TestOrder): Promise<PlacedTestOrder> {
  const unitPrice = order.unitPriceVnd ?? 100_000;
  return inTransaction(pool, async (client) => {
    await client.query(
      'UPDATE inventory SET available = available - $2, updated_at = now() WHERE product_id = $1',
      [order.productId, order.quantity],
    );
    const status = order.status ?? 'pending_payment';
    const { rows } = await client.query<{ id: string; expires_at: Date }>(
      `INSERT INTO orders (status, total_vnd, customer_ref, request_id, created_at, expires_at, paid_at)
       VALUES ($1::order_status, $2, 'worker-test', $3,
               now() - make_interval(secs => $4::double precision / 1000),
               now() + make_interval(secs => $5::double precision / 1000),
               CASE WHEN $6::boolean THEN now() END)
       RETURNING id, expires_at`,
      [
        status,
        unitPrice * order.quantity,
        order.requestId ?? null,
        order.createdAgoMs ?? 0,
        order.expiresInMs ?? 15 * 60_000,
        status === 'paid',
      ],
    );
    const placed = rows[0];
    if (placed === undefined) throw new Error('INSERT INTO orders returned no row');
    await client.query(
      `INSERT INTO order_items (order_id, product_id, quantity, unit_price_vnd)
       VALUES ($1, $2, $3, $4)`,
      [placed.id, order.productId, order.quantity, unitPrice],
    );
    return { id: placed.id, expiresAt: placed.expires_at };
  });
}

export async function productBySku(
  pool: Pool,
  sku: string,
): Promise<{ id: string; name: string; initial: number; available: number }> {
  const { rows } = await pool.query<{
    id: string;
    name: string;
    initial: number;
    available: number;
  }>(
    `SELECT p.id, p.name, i.initial, i.available
       FROM products AS p JOIN inventory AS i ON i.product_id = p.id
      WHERE p.sku = $1`,
    [sku],
  );
  const product = rows[0];
  if (product === undefined) throw new Error(`no product ${sku}`);
  return product;
}

export async function available(pool: Pool, productId: string): Promise<number> {
  const { rows } = await pool.query<{ available: number }>(
    'SELECT available FROM inventory WHERE product_id = $1',
    [productId],
  );
  return rows[0]?.available ?? Number.NaN;
}

export async function orderRow(
  pool: Pool,
  id: string,
): Promise<{ status: string; close_reason: string | null; closed_at: Date | null }> {
  const { rows } = await pool.query<{
    status: string;
    close_reason: string | null;
    closed_at: Date | null;
  }>('SELECT status, close_reason, closed_at FROM orders WHERE id = $1', [id]);
  const row = rows[0];
  if (row === undefined) throw new Error(`no order ${id}`);
  return row;
}
