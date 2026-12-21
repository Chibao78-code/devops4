'use client';

// Checkout (docs/specs/S1-09-web.md BR-W31 to BR-W33): load the product, choose the quantity, place
// one order with POST /api/orders, then go to the payment page or explain what went wrong.
import { use, useCallback, useEffect, useState } from 'react';
import { browser } from 'react-dom';
import { callApi, ORDER_TIMEOUT_MS } from '../lib/api-client.ts';
import { parseProduct, type Product } from '../lib/api-types.ts';
import {
  checkoutOutcome,
  orderRequest,
  parseCheckoutQuery,
  type CheckoutOutcome,
} from '../lib/checkout.ts';
import { customerRefSource } from '../lib/customer-ref.ts';
import { formatVnd } from '../lib/format.ts';
import { orderHref, productHref } from '../lib/links.ts';
import { clampQuantity, maxQuantity, priceAt } from '../lib/sale.ts';
import { ErrorNotice } from './error-notice.tsx';
import { PriceInfo, StockInfo } from './price-info.tsx';

const customerRef = customerRefSource(
  () => (typeof localStorage === 'undefined' ? undefined : localStorage),
  () => crypto.randomUUID(),
);

type LoadState =
  | { kind: 'loading' }
  | { kind: 'not_found'; requestId: string }
  | { kind: 'failed'; requestId: string }
  | { kind: 'ready'; product: Product; now: number };

type Problem = Exclude<CheckoutOutcome, { kind: 'redirect' }>;

export function CheckoutForm({ productId, quantity }: { productId: string; quantity: string }) {
  use(browser('The checkout uses the browser clock and localStorage.'));
  const query = parseCheckoutQuery(productId, quantity);
  if (!query.ok) {
    return (
      <div className="notice error" role="alert">
        <p data-testid="error-message">Liên kết không hợp lệ</p>
        <a href="/">Về trang chủ</a>
      </div>
    );
  }
  return <Checkout productId={query.productId} initialQuantity={query.quantity} />;
}

function Checkout({ productId, initialQuantity }: { productId: string; initialQuantity: number }) {
  const [load, setLoad] = useState<LoadState>({ kind: 'loading' });
  const [quantity, setQuantity] = useState(String(initialQuantity));
  const [placing, setPlacing] = useState(false);
  const [problem, setProblem] = useState<Problem | undefined>();
  const [blockedUntil, setBlockedUntil] = useState<number | undefined>();

  const loadProduct = useCallback(
    async (isCurrent: () => boolean = () => true) => {
      const result = await callApi({ path: `/api/public/products/${productId}` });
      if (!isCurrent()) return;
      if (result.kind === 'response' && result.status === 404) {
        setLoad({ kind: 'not_found', requestId: result.requestId });
        return;
      }
      const product =
        result.kind === 'response' && result.status === 200 ? parseProduct(result.body) : undefined;
      if (product === undefined) {
        setLoad({ kind: 'failed', requestId: result.requestId });
        return;
      }
      const now = Date.now();
      setQuantity((current) => String(clampQuantity(current, maxQuantity(product, now))));
      setLoad({ kind: 'ready', product, now });
    },
    [productId],
  );

  useEffect(() => {
    let current = true;
    void loadProduct(() => current);
    return () => {
      current = false;
    };
  }, [loadProduct]);

  // The place-order button stays off while a 429 lasts (BR-W33).
  useEffect(() => {
    if (blockedUntil === undefined) return;
    const timer = setTimeout(
      () => setBlockedUntil(undefined),
      Math.max(0, blockedUntil - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [blockedUntil]);

  if (load.kind === 'loading') return <p className="muted">Đang tải sản phẩm…</p>;
  if (load.kind === 'not_found') {
    return <ErrorNotice message="Không tìm thấy sản phẩm" requestId={load.requestId} />;
  }
  if (load.kind === 'failed') {
    return (
      <ErrorNotice
        message="Chưa tải được sản phẩm."
        requestId={load.requestId}
        onRetry={() => {
          setLoad({ kind: 'loading' });
          void loadProduct();
        }}
      />
    );
  }

  const { product, now } = load;
  const max = maxQuantity(product, now);
  const units = clampQuantity(quantity, max);
  const soldOut = max < 1;

  const placeOrder = async () => {
    setPlacing(true);
    setProblem(undefined);
    // One click, one request; a failed request is never sent again on its own, because the first
    // one may have created the order (BR-W32, BR-W33).
    const result = await callApi({
      method: 'POST',
      path: '/api/orders',
      body: orderRequest(customerRef(), product.id, units),
      timeoutMs: ORDER_TIMEOUT_MS,
    });
    const outcome = checkoutOutcome(result);
    if (outcome.kind === 'redirect') {
      window.location.assign(outcome.payUrl);
      return;
    }
    if (outcome.kind === 'quantity_over_limit') setQuantity(String(outcome.limit));
    if (outcome.kind === 'rate_limited') {
      setBlockedUntil(Date.now() + outcome.retryAfterSeconds * 1000);
    }
    setProblem(outcome);
    setPlacing(false);
  };

  return (
    <section>
      <h2 data-testid="product-name">{product.name}</h2>
      <PriceInfo product={product} now={now} showLimit />
      <StockInfo available={product.available} />
      <div className="buy-box">
        <label>
          Số lượng{' '}
          <input
            data-testid="quantity-input"
            type="number"
            inputMode="numeric"
            min={1}
            max={Math.max(1, max)}
            step={1}
            value={quantity}
            disabled={soldOut || placing}
            onChange={(event) => setQuantity(event.target.value)}
            onBlur={() => setQuantity(String(units))}
          />
        </label>
      </div>
      <p>
        Tạm tính:{' '}
        <strong data-testid="checkout-total">
          {formatVnd(priceAt(product, now).current * units)}
        </strong>
      </p>
      <p className="muted">Giá cuối cùng được tính khi đặt hàng.</p>
      <button
        type="button"
        data-testid="place-order-button"
        disabled={soldOut || placing || blockedUntil !== undefined}
        onClick={() => void placeOrder()}
      >
        {placing ? 'Đang đặt hàng…' : 'Đặt hàng'}
      </button>
      {problem !== undefined && (
        <ProblemNotice
          problem={problem}
          productId={product.id}
          onRetry={blockedUntil === undefined ? () => void placeOrder() : undefined}
        />
      )}
    </section>
  );
}

function ProblemNotice({
  problem,
  productId,
  onRetry,
}: {
  problem: Problem;
  productId: string;
  onRetry: (() => void) | undefined;
}) {
  switch (problem.kind) {
    case 'out_of_stock':
      return (
        <ErrorNotice message={problem.message} requestId={problem.requestId}>
          <p>
            <a href={productHref(productId)}>Xem lại sản phẩm</a>
          </p>
        </ErrorNotice>
      );
    case 'payment_unavailable':
      return (
        <ErrorNotice message={problem.message} requestId={problem.requestId} onRetry={onRetry}>
          <p>
            <a data-testid="order-link" href={orderHref(problem.orderId)}>
              Xem đơn hàng
            </a>
          </p>
        </ErrorNotice>
      );
    case 'rate_limited':
      return <ErrorNotice message={problem.message} requestId={problem.requestId} />;
    default:
      return (
        <ErrorNotice message={problem.message} requestId={problem.requestId} onRetry={onRetry} />
      );
  }
}
