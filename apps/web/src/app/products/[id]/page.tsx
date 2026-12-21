import { notFound } from 'next/navigation';
import { BuyBox } from '../../../components/buy-box.tsx';
import { PriceInfo, StockInfo } from '../../../components/price-info.tsx';
import { isUuid } from '../../../lib/ids.ts';
import { safeImagePath } from '../../../lib/images.ts';
import { maxQuantity } from '../../../lib/sale.ts';
import { fetchProduct } from '../../../server/api.ts';

// ISR (docs/specs/S1-09-web.md BR-W01, BR-W02): nothing is rendered at build time. A page is rendered
// at its first request, then served from the Next.js cache for 600 s or until the worker revalidates
// the tag product:{id} after a price or stock change.
export const revalidate = 600;

export function generateStaticParams(): { id: string }[] {
  return [];
}

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // A malformed id never reaches the api (BR-W01).
  if (!isUuid(id)) notFound();
  const product = await fetchProduct(id);
  if (product === undefined) notFound();

  // Sale state at render time: the cached page changes only when the worker revalidates it at
  // starts_at and ends_at (BR-W12, TL decision D5), so the page has no countdown.
  const now = Date.now();
  return (
    <article className="product-detail">
      <img src={safeImagePath(product.image_path)} alt={product.name} width={480} height={480} />
      <div>
        <h1 data-testid="product-name">{product.name}</h1>
        <p className="muted">Mã sản phẩm: {product.sku}</p>
        <PriceInfo product={product} now={now} showLimit />
        <StockInfo available={product.available} />
        <BuyBox productId={product.id} max={maxQuantity(product, now)} />
      </div>
    </article>
  );
}
