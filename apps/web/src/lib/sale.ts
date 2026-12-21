// Price, flash sale and quantity rules of the shop pages (docs/specs/S1-09-web.md BR-W10 to BR-W13).
// The price shown is for display only; the api computes the real total when the order is placed.
import type { FlashSaleView, Product } from './api-types.ts';

/** Largest quantity of one order line (apps/api/src/orders.ts MAX_QUANTITY). */
export const MAX_ORDER_QUANTITY = 10;

export type SalePhase = 'none' | 'upcoming' | 'running';

/**
 * Where `now` (epoch ms) falls against the sale: running when `starts_at <= now < ends_at`. A sale that
 * already ended, for example in a view still in a cache, counts as no sale (BR-W12).
 */
export function salePhase(sale: FlashSaleView | null, now: number): SalePhase {
  if (sale === null) return 'none';
  const startsAt = Date.parse(sale.starts_at);
  const endsAt = Date.parse(sale.ends_at);
  if (Number.isNaN(startsAt) || Number.isNaN(endsAt)) return 'none';
  if (now < startsAt) return 'upcoming';
  return now < endsAt ? 'running' : 'none';
}

export interface PriceView {
  /** Price that applies at `now`. */
  current: number;
  /** Regular price, set only while a sale runs (shown struck through). */
  regular: number | null;
  phase: SalePhase;
  sale: FlashSaleView | null;
}

export function priceAt(product: Product, now: number): PriceView {
  const phase = salePhase(product.flash_sale, now);
  if (phase === 'running' && product.flash_sale !== null) {
    return {
      current: product.flash_sale.sale_price_vnd,
      regular: product.price_vnd,
      phase,
      sale: product.flash_sale,
    };
  }
  return {
    current: product.price_vnd,
    regular: null,
    phase,
    sale: phase === 'upcoming' ? product.flash_sale : null,
  };
}

/** `min(10, available, per_order_limit while the sale runs)`, 0 when out of stock (BR-W13). */
export function maxQuantity(product: Product, now: number): number {
  const limits = [MAX_ORDER_QUANTITY, product.available];
  if (salePhase(product.flash_sale, now) === 'running' && product.flash_sale !== null) {
    limits.push(product.flash_sale.per_order_limit);
  }
  return Math.max(0, Math.min(...limits));
}

/**
 * A quantity typed in or read from the URL, brought to the nearest whole number in 1..max. Anything
 * that is not a number becomes 1. With max 0 (out of stock) the result is 1 and the buy button is off.
 */
export function clampQuantity(value: unknown, max: number): number {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number.parseInt(value, 10)
        : Number.NaN;
  if (!Number.isFinite(parsed)) return 1;
  return Math.min(Math.max(1, Math.trunc(parsed)), Math.max(1, max));
}
