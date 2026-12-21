import type { Metadata } from 'next';
import { Suspense } from 'react';
import { OrderStatus } from '../../../components/order-status.tsx';

// The payment page sends the buyer back here (return_url, BR-W34). Never cached; the browser polls
// GET /api/orders/{id} through Caddy (docs/specs/S1-09-web.md BR-W04, BR-W40 to BR-W44).
export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Đơn hàng' };

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <h1>Đơn hàng</h1>
      <Suspense fallback={<p className="muted">Đang tải đơn hàng…</p>}>
        <OrderStatus orderId={id} />
      </Suspense>
    </>
  );
}
