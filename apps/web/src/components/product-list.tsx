'use client';

// Product list of the home page, loaded by the browser from /api/public/products (BR-W03, D25).
import { use, useCallback, useEffect, useState } from 'react';
import { browser } from 'react-dom';
import { callApi, type ApiResult } from '../lib/api-client.ts';
import { parseProductList, type Product } from '../lib/api-types.ts';
import { safeImagePath } from '../lib/images.ts';
import { productHref } from '../lib/links.ts';
import { ErrorNotice } from './error-notice.tsx';
import { PriceInfo, StockInfo } from './price-info.tsx';

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; products: Product[]; now: number }
  | { kind: 'failed'; requestId: string };

export function ProductList() {
  use(browser('The product list is loaded by the browser from the api.'));
  const [state, setState] = useState<State>({ kind: 'loading' });

  const load = useCallback(async (isCurrent: () => boolean = () => true) => {
    const result: ApiResult = await callApi({ path: '/api/public/products' });
    if (!isCurrent()) return;
    const products =
      result.kind === 'response' && result.status === 200
        ? parseProductList(result.body)
        : undefined;
    setState(
      products === undefined
        ? { kind: 'failed', requestId: result.requestId }
        : { kind: 'ready', products, now: Date.now() },
    );
  }, []);

  useEffect(() => {
    let current = true;
    void load(() => current);
    return () => {
      current = false;
    };
  }, [load]);

  if (state.kind === 'loading') return <p className="muted">Đang tải sản phẩm…</p>;
  if (state.kind === 'failed') {
    return (
      <ErrorNotice
        message="Chưa tải được danh sách sản phẩm."
        requestId={state.requestId}
        onRetry={() => {
          setState({ kind: 'loading' });
          void load();
        }}
      />
    );
  }
  return (
    <ul className="product-grid">
      {state.products.map((product) => (
        <li
          key={product.id}
          className="product-card"
          data-testid="product-card"
          data-product-id={product.id}
        >
          <a href={productHref(product.id)}>
            <img
              src={safeImagePath(product.image_path)}
              alt={product.name}
              width={240}
              height={240}
              loading="lazy"
            />
            <h2 data-testid="product-name">{product.name}</h2>
          </a>
          <PriceInfo product={product} now={state.now} />
          <StockInfo available={product.available} />
        </li>
      ))}
    </ul>
  );
}
