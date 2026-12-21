// Price, flash sale and stock of a product at a given time (docs/specs/S1-09-web.md BR-W10 to BR-W12).
// No hooks: the product page renders it on the server at ISR render time, the home page and the
// checkout in the browser with the browser clock.
import type { Product } from '../lib/api-types.ts';
import { formatVietnamTime, formatVnd } from '../lib/format.ts';
import { priceAt } from '../lib/sale.ts';

export function PriceInfo({
  product,
  now,
  showLimit = false,
}: {
  product: Product;
  now: number;
  /** The product page also says how many units one order may take during the sale. */
  showLimit?: boolean;
}) {
  const price = priceAt(product, now);
  return (
    <div className="price-info">
      {price.phase === 'running' && (
        <span className="badge" data-testid="flash-sale-badge">
          Flash sale
        </span>
      )}
      <p>
        <span className="price" data-testid="product-price">
          {formatVnd(price.current)}
        </span>
        {price.regular !== null && (
          <s className="price-regular" data-testid="product-regular-price">
            {formatVnd(price.regular)}
          </s>
        )}
      </p>
      {price.phase === 'running' && price.sale !== null && (
        <>
          <p data-testid="flash-sale-ends">Kết thúc lúc {formatVietnamTime(price.sale.ends_at)}</p>
          {showLimit && <p>Tối đa {price.sale.per_order_limit} cái mỗi đơn</p>}
        </>
      )}
      {price.phase === 'upcoming' && price.sale !== null && (
        <p data-testid="flash-sale-upcoming">
          Flash sale {formatVnd(price.sale.sale_price_vnd)} từ{' '}
          {formatVietnamTime(price.sale.starts_at)}
        </p>
      )}
    </div>
  );
}

export function StockInfo({ available }: { available: number }) {
  return available > 0 ? (
    <p className="stock" data-testid="product-stock">
      Còn {available}
    </p>
  ) : (
    <p className="stock sold-out" data-testid="product-stock">
      Hết hàng
    </p>
  );
}
