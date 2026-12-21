import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Product } from '../../src/lib/api-types.ts';
import { clampQuantity, maxQuantity, priceAt, salePhase } from '../../src/lib/sale.ts';

const STARTS = Date.parse('2027-01-05T05:00:00Z');
const ENDS = Date.parse('2027-01-05T07:00:00Z');

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c',
    sku: 'FM-0001',
    name: 'FlashMart Phone X',
    price_vnd: 9_990_000,
    image_path: '/images/products/fm-0001.svg',
    available: 100,
    flash_sale: {
      id: '0c9d8e7f-6a5b-4c3d-9e2f-1a0b9c8d7e6f',
      sale_price_vnd: 4_990_000,
      starts_at: new Date(STARTS).toISOString(),
      ends_at: new Date(ENDS).toISOString(),
      per_order_limit: 2,
    },
    updated_at: '2027-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('salePhase (BR-W12)', () => {
  it('runs from starts_at included to ends_at excluded', () => {
    const sale = product().flash_sale;
    assert.equal(salePhase(sale, STARTS - 1), 'upcoming');
    assert.equal(salePhase(sale, STARTS), 'running');
    assert.equal(salePhase(sale, ENDS - 1), 'running');
    assert.equal(salePhase(sale, ENDS), 'none');
  });

  it('treats no sale or unreadable times as no sale', () => {
    assert.equal(salePhase(null, STARTS), 'none');
    const broken = { ...product().flash_sale!, starts_at: 'soon' };
    assert.equal(salePhase(broken, STARTS), 'none');
  });
});

describe('priceAt (BR-W10, BR-W12)', () => {
  it('shows the sale price and the struck regular price while the sale runs', () => {
    const price = priceAt(product(), STARTS + 1);
    assert.equal(price.current, 4_990_000);
    assert.equal(price.regular, 9_990_000);
    assert.equal(price.phase, 'running');
  });

  it('shows the regular price and announces the sale before it starts', () => {
    const price = priceAt(product(), STARTS - 1);
    assert.equal(price.current, 9_990_000);
    assert.equal(price.regular, null);
    assert.equal(price.sale?.sale_price_vnd, 4_990_000);
  });

  it('ignores a sale that ended, e.g. in a view still in a cache', () => {
    const price = priceAt(product(), ENDS);
    assert.equal(price.current, 9_990_000);
    assert.equal(price.sale, null);
    assert.equal(price.phase, 'none');
  });
});

describe('maxQuantity and clampQuantity (BR-W13)', () => {
  it('is the smallest of 10, the stock and the sale limit while the sale runs', () => {
    assert.equal(maxQuantity(product(), STARTS), 2);
    assert.equal(maxQuantity(product(), STARTS - 1), 10);
    assert.equal(maxQuantity(product({ available: 3, flash_sale: null }), STARTS), 3);
    assert.equal(maxQuantity(product({ available: 0 }), STARTS), 0);
  });

  it('brings any input to the nearest whole number in range', () => {
    assert.equal(clampQuantity('3', 2), 2);
    assert.equal(clampQuantity('0', 5), 1);
    assert.equal(clampQuantity('-4', 5), 1);
    assert.equal(clampQuantity('2.7', 5), 2);
    assert.equal(clampQuantity('abc', 5), 1);
    assert.equal(clampQuantity(undefined, 5), 1);
    assert.equal(clampQuantity(7, 10), 7);
    assert.equal(clampQuantity('4', 0), 1, 'out of stock: 1, and the button is off');
  });
});
