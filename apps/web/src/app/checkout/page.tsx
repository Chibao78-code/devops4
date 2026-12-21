import type { Metadata } from 'next';
import { Suspense } from 'react';
import { CheckoutForm } from '../../components/checkout-form.tsx';

// Never cached (private, no-store); the browser loads the product and places the order through
// Caddy, the server never calls the api for this page (docs/specs/S1-09-web.md BR-W04).
export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Đặt hàng' };

type SearchParams = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined): string =>
  (Array.isArray(value) ? value[0] : value) ?? '';

export default async function CheckoutPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const query = await searchParams;
  return (
    <>
      <h1>Đặt hàng</h1>
      <Suspense fallback={<p className="muted">Đang tải…</p>}>
        <CheckoutForm productId={first(query['product_id'])} quantity={first(query['quantity'])} />
      </Suspense>
    </>
  );
}
