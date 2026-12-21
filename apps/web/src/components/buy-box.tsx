'use client';

// Quantity and "Mua ngay" of the product page (docs/specs/S1-09-web.md BR-W13, BR-W30). The page
// HTML is cached, so `max` is the limit at render time; the checkout checks again with fresh data.
import { useState, type FormEvent } from 'react';
import { checkoutHref } from '../lib/links.ts';
import { clampQuantity } from '../lib/sale.ts';

export function BuyBox({ productId, max }: { productId: string; max: number }) {
  const [quantity, setQuantity] = useState('1');
  const soldOut = max < 1;

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    window.location.assign(checkoutHref(productId, clampQuantity(quantity, max)));
  };

  // Without JavaScript the form still works: a GET to /checkout, which clamps the quantity.
  return (
    <form className="buy-box" action="/checkout" method="get" noValidate onSubmit={onSubmit}>
      <input type="hidden" name="product_id" value={productId} />
      <label>
        Số lượng{' '}
        <input
          data-testid="quantity-input"
          type="number"
          name="quantity"
          inputMode="numeric"
          min={1}
          max={Math.max(1, max)}
          step={1}
          value={quantity}
          disabled={soldOut}
          onChange={(event) => setQuantity(event.target.value)}
          onBlur={() => setQuantity(String(clampQuantity(quantity, max)))}
        />
      </label>
      <button type="submit" data-testid="buy-button" disabled={soldOut}>
        Mua ngay
      </button>
    </form>
  );
}
