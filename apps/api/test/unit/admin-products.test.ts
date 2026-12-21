import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  flashSaleRequestSchema,
  flashSaleTimeProblems,
  MAX_PRICE_VND,
  productPatchSchema,
  type FlashSaleRequest,
} from '../../src/admin-products.ts';
import { problemsOf } from '../../src/http.ts';

const productId = '6F1C2A9E-3B7D-4C1E-9A55-2D8E4B1F0C77';
// Before the sale of the OpenAPI example (12:00 to 14:00 at +07:00, so 05:00 to 07:00 UTC).
const now = Date.parse('2027-01-05T04:00:00Z');

describe('PATCH body (BR-A30, AdminProductPatch)', () => {
  it('accepts a price, a stock delta, or both', () => {
    assert.deepEqual(productPatchSchema.parse({ price_vnd: 590_000 }), { price_vnd: 590_000 });
    assert.deepEqual(productPatchSchema.parse({ stock_delta: -5 }), { stock_delta: -5 });
    assert.deepEqual(productPatchSchema.parse({ price_vnd: MAX_PRICE_VND, stock_delta: 1 }), {
      price_vnd: MAX_PRICE_VND,
      stock_delta: 1,
    });
  });

  it('refuses the bodies of AC-S1-08-09 with one problem each, without echoing values', () => {
    const bad: unknown[] = [
      {},
      { price_vnd: 0 },
      { price_vnd: 20_000_001 },
      { price_vnd: 1.5 },
      { price_vnd: '590000' },
      { stock_delta: 0 },
      { stock: 10 },
      { stock_delta: 1_000_001 },
      { stock_delta: -1_000_001 },
      null,
    ];
    for (const body of bad) {
      const parsed = productPatchSchema.safeParse(body);
      assert.equal(parsed.success, false, JSON.stringify(body));
      const problems = problemsOf(parsed.error?.issues ?? []);
      assert.ok(problems.length >= 1, JSON.stringify(body));
      assert.doesNotMatch(problems.join(' '), /590000|20000001|1\.5/, JSON.stringify(body));
    }
    assert.deepEqual(problemsOf(productPatchSchema.safeParse({}).error?.issues ?? []), [
      '(body): expected price_vnd, stock_delta or both',
    ]);
    assert.deepEqual(
      problemsOf(productPatchSchema.safeParse({ stock_delta: 0 }).error?.issues ?? []),
      ['stock_delta: must not be 0'],
    );
  });
});

describe('flash sale body (BR-A40, FlashSaleCreateRequest)', () => {
  const valid = {
    product_id: productId,
    sale_price_vnd: 590_000,
    starts_at: '2027-01-05T12:00:00+07:00',
    ends_at: '2027-01-05T14:00:00+07:00',
    per_order_limit: 2,
  };

  it('accepts the example of the OpenAPI contract and lower-cases the product id', () => {
    const parsed = flashSaleRequestSchema.parse(valid);
    assert.equal(parsed.product_id, productId.toLowerCase());
    assert.deepEqual(flashSaleTimeProblems(parsed, now), []);
  });

  it('refuses missing or extra fields, times without a zone and limits outside 1 to 10', () => {
    const bad: unknown[] = [
      { ...valid, per_order_limit: 0 },
      { ...valid, per_order_limit: 11 },
      { ...valid, sale_price_vnd: 0 },
      { ...valid, starts_at: '2027-01-05T12:00:00' },
      { ...valid, ends_at: 'tomorrow' },
      { ...valid, product_id: 'not-a-uuid' },
      { ...valid, note: 'x' },
      { product_id: productId },
    ];
    for (const body of bad) {
      assert.equal(flashSaleRequestSchema.safeParse(body).success, false, JSON.stringify(body));
    }
  });

  it('checks the order of the times, an end in the future and at most 31 days', () => {
    const at = (startsAt: string, endsAt: string): FlashSaleRequest =>
      flashSaleRequestSchema.parse({ ...valid, starts_at: startsAt, ends_at: endsAt });
    assert.deepEqual(
      flashSaleTimeProblems(at('2027-01-05T10:00:00Z', '2027-01-05T10:00:00Z'), now),
      ['ends_at: must be after starts_at'],
    );
    assert.deepEqual(
      flashSaleTimeProblems(at('2027-01-05T01:00:00Z', '2027-01-05T02:00:00Z'), now),
      ['ends_at: must be in the future'],
    );
    assert.deepEqual(
      flashSaleTimeProblems(at('2027-01-05T10:00:00Z', '2027-02-06T10:00:00Z'), now),
      ['ends_at: must be at most 31 days after starts_at'],
    );
    // Exactly 31 days, and a start in the past (the sale runs at once), are fine.
    assert.deepEqual(
      flashSaleTimeProblems(at('2027-01-05T10:00:00Z', '2027-02-05T10:00:00Z'), now),
      [],
    );
    assert.deepEqual(
      flashSaleTimeProblems(at('2027-01-04T10:00:00Z', '2027-01-06T10:00:00Z'), now),
      [],
    );
  });
});
