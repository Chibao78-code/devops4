// order-paid (spec section 6.3): compose the confirmation e-mail of a paid order and queue it as an
// `email` job. The e-mail job id is fixed per order (`order-confirmation-{order_id}`), so running
// order-paid again does not queue a second e-mail while the first job is kept (BR-P77).
import { confirmationEmailJob, withTraceContext, type OrderJob } from '@flashmart/jobs';
import { withProducerSpan } from '@flashmart/telemetry';
import type { Queue } from 'bullmq';
import type { Pool } from 'pg';
import type { WorkerMetrics } from '../metrics.ts';
import type { JobResult } from '../runner.ts';

export interface OrderPaidDeps {
  pool: Pool;
  metrics: WorkerMetrics;
  emailQueue: Pick<Queue, 'add'>;
  /** EMAIL_TO: orders have no customer address (BR-P79). */
  emailTo: string;
}

export interface ConfirmationOrder {
  id: string;
  totalVnd: number;
  paidAt: Date;
  items: { name: string; quantity: number; unitPriceVnd: number }[];
}

export type OrderPaidResult = 'email_queued' | 'order_not_paid' | 'order_not_found';

const vnd = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' });
const vietnamTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export const formatVnd = (amount: number): string => vnd.format(amount);
export const formatVietnamTime = (at: Date): string => vietnamTime.format(at);

/** Subject and plain text of the confirmation, in Vietnamese (BR-P78, TL decision D6). */
export function composeConfirmation(order: ConfirmationOrder): { subject: string; text: string } {
  const lines = order.items.map(
    (item) => `- ${item.name} × ${item.quantity}: ${formatVnd(item.unitPriceVnd)}`,
  );
  const text = [
    'Cảm ơn bạn đã mua hàng tại FlashMart.',
    '',
    `Mã đơn hàng: ${order.id}`,
    `Thanh toán lúc: ${formatVietnamTime(order.paidAt)} (giờ Việt Nam)`,
    '',
    'Sản phẩm:',
    ...lines,
    '',
    `Tổng cộng: ${formatVnd(order.totalVnd)}`,
    '',
    'Email giả lập, không có giao dịch thật.',
  ].join('\n');
  return { subject: `FlashMart: đơn hàng ${order.id} đã thanh toán`, text };
}

export async function queueConfirmation(
  { pool, metrics, emailQueue, emailTo }: OrderPaidDeps,
  payload: OrderJob,
): Promise<JobResult & { result: OrderPaidResult }> {
  const { rows } = await metrics.timeQuery('order_confirmation_lookup', () =>
    pool.query<{ status: string; total_vnd: number; paid_at: Date | null }>(
      'SELECT status, total_vnd, paid_at FROM orders WHERE id = $1',
      [payload.order_id],
    ),
  );
  const order = rows[0];
  if (order === undefined) return { result: 'order_not_found' };
  if (order.status !== 'paid' || order.paid_at === null) return { result: 'order_not_paid' };

  const items = await metrics.timeQuery('order_confirmation_items', () =>
    pool.query<{ name: string; quantity: number; unit_price_vnd: number }>(
      `SELECT p.name, oi.quantity, oi.unit_price_vnd
         FROM order_items AS oi
         JOIN products AS p ON p.id = oi.product_id
        WHERE oi.order_id = $1
        ORDER BY p.name`,
      [payload.order_id],
    ),
  );
  const { subject, text } = composeConfirmation({
    id: payload.order_id,
    totalVnd: order.total_vnd,
    paidAt: order.paid_at,
    items: items.rows.map((row) => ({
      name: row.name,
      quantity: row.quantity,
      unitPriceVnd: row.unit_price_vnd,
    })),
  });
  const job = confirmationEmailJob({
    orderId: payload.order_id,
    to: emailTo,
    subject,
    text,
    requestId: payload.request_id,
  });
  // The e-mail job continues the trace of this one (tracing on only, plan 13.1).
  await withProducerSpan('email', {}, (carrier) =>
    emailQueue.add(job.name, withTraceContext(job.data, carrier), job.opts),
  );
  return { result: 'email_queued' };
}
