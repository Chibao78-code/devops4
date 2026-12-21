import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ADMIN_MESSAGES,
  flashSaleNotice,
  flashSaleRequest,
  loginFailureNotice,
  parsePerOrderLimit,
  parsePrice,
  parseStockDelta,
  productUpdateNotice,
  vietnamLocalToIso,
  type FlashSaleForm,
} from '../../src/lib/admin.ts';
import type { ApiResult } from '../../src/lib/api-client.ts';

const response = (status: number, body: unknown): ApiResult => ({
  kind: 'response',
  status,
  body,
  requestId: 'rid-a',
});

describe('admin input checks (S1-08 sections 2.5, 2.6)', () => {
  it('accepts prices from 1 to 20 000 000', () => {
    assert.deepEqual(parsePrice(' 590000 '), { ok: true, value: 590_000 });
    assert.equal(parsePrice('20000000').ok, true);
    for (const bad of ['0', '20000001', '1.5', '-3', 'abc', '', '1e6']) {
      assert.equal(parsePrice(bad).ok, false, bad);
    }
  });

  it('accepts a non-zero stock change from -1 000 000 to 1 000 000', () => {
    assert.deepEqual(parseStockDelta('-20'), { ok: true, value: -20 });
    assert.deepEqual(parseStockDelta('5'), { ok: true, value: 5 });
    for (const bad of ['0', '1000001', '-1000001', '2.5', '']) {
      assert.equal(parseStockDelta(bad).ok, false, bad);
    }
  });

  it('accepts a per order limit from 1 to 10', () => {
    assert.equal(parsePerOrderLimit('10').ok, true);
    assert.equal(parsePerOrderLimit('11').ok, false);
    assert.equal(parsePerOrderLimit('0').ok, false);
  });
});

describe('vietnamLocalToIso (BR-W66)', () => {
  it('reads datetime-local values as Vietnam time with the +07:00 offset', () => {
    assert.equal(vietnamLocalToIso('2027-01-05T12:00'), '2027-01-05T12:00:00+07:00');
    assert.equal(vietnamLocalToIso('2027-01-05T12:00:30'), '2027-01-05T12:00:30+07:00');
    assert.equal(Date.parse(vietnamLocalToIso('2027-01-05T12:00') ?? ''), Date.UTC(2027, 0, 5, 5));
    assert.equal(vietnamLocalToIso(''), undefined);
    assert.equal(vietnamLocalToIso('2027-13-45T99:99'), undefined);
  });
});

describe('flashSaleRequest', () => {
  const now = Date.parse('2027-01-05T05:00:00Z'); // 12:00 in Vietnam
  const form = (overrides: Partial<FlashSaleForm> = {}): FlashSaleForm => ({
    productId: 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c',
    salePrice: '590000',
    startsAt: '2027-01-05T12:01',
    endsAt: '2027-01-05T14:00',
    perOrderLimit: '2',
    ...overrides,
  });

  it('builds the api body', () => {
    assert.deepEqual(flashSaleRequest(form(), now), {
      ok: true,
      value: {
        product_id: 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c',
        sale_price_vnd: 590_000,
        starts_at: '2027-01-05T12:01:00+07:00',
        ends_at: '2027-01-05T14:00:00+07:00',
        per_order_limit: 2,
      },
    });
  });

  it('refuses a missing product, wrong order of times, an end in the past, more than 31 days', () => {
    assert.equal(flashSaleRequest(form({ productId: '' }), now).ok, false);
    assert.equal(flashSaleRequest(form({ endsAt: '2027-01-05T12:01' }), now).ok, false);
    assert.equal(
      flashSaleRequest(form({ startsAt: '2027-01-05T10:00', endsAt: '2027-01-05T11:59' }), now).ok,
      false,
    );
    assert.equal(flashSaleRequest(form({ endsAt: '2027-02-06T12:02' }), now).ok, false);
    assert.equal(flashSaleRequest(form({ perOrderLimit: '0' }), now).ok, false);
    assert.equal(flashSaleRequest(form({ salePrice: '0' }), now).ok, false);
  });
});

describe('admin notices (BR-W61, BR-W65, BR-W66)', () => {
  it('uses one sentence for every failed login and says how long to wait after a 429', () => {
    assert.equal(
      loginFailureNotice(response(401, { error: 'invalid_credentials' })).text,
      ADMIN_MESSAGES.badCredentials,
    );
    assert.equal(
      loginFailureNotice(response(400, { error: 'invalid_request' })).text,
      ADMIN_MESSAGES.badCredentials,
    );
    const limited = loginFailureNotice(
      response(429, { error: 'rate_limited', retry_after_seconds: 30 }),
    );
    assert.equal(limited.text, 'Đăng nhập sai quá nhiều lần, thử lại sau 30 giây');
    assert.equal(limited.requestId, 'rid-a');
  });

  it('reports the cdn_invalidation result of a product change', () => {
    assert.equal(
      productUpdateNotice(response(200, { cdn_invalidation: 'queued' })).text,
      ADMIN_MESSAGES.saved,
    );
    const warn = productUpdateNotice(response(200, { cdn_invalidation: 'enqueue_failed' }));
    assert.equal(warn.tone, 'warning');
    assert.equal(warn.text, ADMIN_MESSAGES.savedNotInvalidated);
    assert.equal(
      productUpdateNotice(response(200, { cdn_invalidation: 'not_needed' })).text,
      ADMIN_MESSAGES.nothingChanged,
    );
    const range = productUpdateNotice(
      response(409, { error: 'stock_out_of_range', available: 15 }),
    );
    assert.equal(range.text, 'Chỉ bớt được tối đa 15 cái');
    assert.equal(range.requestId, 'rid-a');
  });

  it('explains the conflicts of a new flash sale', () => {
    const lower = flashSaleNotice(
      response(409, { error: 'sale_price_not_lower', price_vnd: 590_000 }),
    );
    assert.equal(lower.text, 'Giá sale phải thấp hơn giá hiện tại 590.000\u00a0₫');
    assert.equal(
      flashSaleNotice(response(409, { error: 'flash_sale_overlap', flash_sale_id: 'x' })).text,
      ADMIN_MESSAGES.saleOverlap,
    );
    assert.equal(flashSaleNotice(response(201, { cdn_invalidation: 'scheduled' })).tone, 'success');
    assert.equal(
      flashSaleNotice(response(201, { cdn_invalidation: 'enqueue_failed' })).tone,
      'warning',
    );
    assert.equal(flashSaleNotice({ kind: 'timeout', requestId: 'rid-t' }).requestId, 'rid-t');
  });
});
