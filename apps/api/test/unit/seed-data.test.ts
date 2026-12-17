import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FLASH_SALE_SKU, FLASH_SALE_STOCK, seedProducts } from '../../src/db/seed.ts';

describe('seed data (S1-02)', () => {
  it('has 50 products with unique SKUs, the flash sale product first', () => {
    const list = seedProducts();
    assert.equal(list.length, 50);
    assert.equal(new Set(list.map((p) => p.sku)).size, 50);
    assert.equal(list[0]?.sku, FLASH_SALE_SKU);
    assert.equal(list[0]?.stock, FLASH_SALE_STOCK);
    assert.equal(FLASH_SALE_STOCK, 100);
    assert.equal(list.at(-1)?.sku, 'FM-0050');
  });

  it('uses positive whole-VND prices', () => {
    for (const product of seedProducts()) {
      assert.ok(product.priceVnd > 0 && Number.isInteger(product.priceVnd), product.sku);
    }
  });

  it('is the same on every call', () => {
    assert.deepEqual(seedProducts(), seedProducts());
  });
});
