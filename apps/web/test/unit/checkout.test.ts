import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ApiResult } from '../../src/lib/api-client.ts';
import {
  checkoutOutcome,
  MESSAGES,
  orderRequest,
  parseCheckoutQuery,
} from '../../src/lib/checkout.ts';

const ORDER = 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c';
const response = (status: number, body: unknown, retryAfterSeconds?: number): ApiResult => ({
  kind: 'response',
  status,
  body,
  requestId: 'rid-1',
  ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
});

describe('checkoutOutcome (BR-W33)', () => {
  it('goes to the payment page only for a same-origin /pay/<id>', () => {
    assert.deepEqual(checkoutOutcome(response(201, { pay_url: `/pay/${ORDER}` })), {
      kind: 'redirect',
      payUrl: `/pay/${ORDER}`,
    });
    const foreign = checkoutOutcome(
      response(201, { pay_url: `https://evil.example/pay/${ORDER}` }),
    );
    assert.equal(foreign.kind, 'failed');
  });

  it('maps each refusal of the api to its message, always with the request id', () => {
    const cases: [ApiResult, string, string][] = [
      [
        response(400, { error: 'quantity_over_limit', per_order_limit: 2 }),
        'quantity_over_limit',
        'tối đa 2 cái',
      ],
      [response(400, { error: 'invalid_order' }), 'invalid', MESSAGES.invalid],
      [response(400, { error: 'unknown_product' }), 'invalid', MESSAGES.invalid],
      [response(400, { error: 'invalid_json' }), 'invalid', MESSAGES.invalid],
      [response(409, { error: 'out_of_stock' }), 'out_of_stock', MESSAGES.outOfStock],
      [
        response(429, { error: 'rate_limited', retry_after_seconds: 42 }),
        'rate_limited',
        'thử lại sau 42 giây',
      ],
      [
        response(502, { error: 'payment_provider_error', order_id: ORDER }),
        'payment_unavailable',
        'chưa mở được trang thanh toán',
      ],
      [
        response(504, { error: 'payment_provider_timeout', order_id: ORDER }),
        'payment_unavailable',
        'Đơn sẽ tự huỷ sau 15 phút',
      ],
      [response(502, { error: 'bad_gateway' }), 'failed', MESSAGES.failed],
      [response(504, { error: 'gateway_timeout' }), 'failed', MESSAGES.failed],
      [response(500, { error: 'internal_error' }), 'failed', MESSAGES.failed],
      [{ kind: 'network_error', requestId: 'rid-1' }, 'failed', MESSAGES.failed],
      [{ kind: 'timeout', requestId: 'rid-1' }, 'failed', MESSAGES.failed],
    ];
    for (const [result, kind, text] of cases) {
      const outcome = checkoutOutcome(result);
      assert.equal(outcome.kind, kind, JSON.stringify(result));
      assert.ok(outcome.kind !== 'redirect');
      assert.ok(outcome.message.includes(text), outcome.message);
      assert.equal(outcome.requestId, 'rid-1');
    }
  });

  it('keeps the numbers the page needs: limit, wait and order id', () => {
    const limit = checkoutOutcome(
      response(400, { error: 'quantity_over_limit', per_order_limit: 2 }),
    );
    assert.equal(limit.kind === 'quantity_over_limit' && limit.limit, 2);
    const wait = checkoutOutcome(response(429, { error: 'rate_limited' }, 7));
    assert.equal(
      wait.kind === 'rate_limited' && wait.retryAfterSeconds,
      7,
      'falls back to Retry-After',
    );
    const order = checkoutOutcome(
      response(504, { error: 'payment_provider_timeout', order_id: ORDER }),
    );
    assert.equal(order.kind === 'payment_unavailable' && order.orderId, ORDER);
    const noOrder = checkoutOutcome(
      response(502, { error: 'payment_provider_error', order_id: 'x' }),
    );
    assert.equal(noOrder.kind, 'failed');
  });
});

describe('parseCheckoutQuery (BR-W31)', () => {
  it('accepts a lowercase UUID and a whole quantity from 1 to 10', () => {
    assert.deepEqual(parseCheckoutQuery(ORDER, '3'), { ok: true, productId: ORDER, quantity: 3 });
    assert.deepEqual(parseCheckoutQuery(ORDER, '10'), { ok: true, productId: ORDER, quantity: 10 });
  });

  it('refuses anything else as an invalid link', () => {
    for (const [id, quantity] of [
      [ORDER, '0'],
      [ORDER, '11'],
      [ORDER, '1.5'],
      [ORDER, ''],
      [ORDER, '-1'],
      [ORDER.toUpperCase(), '1'],
      ['abc', '1'],
      ['', ''],
    ] as const) {
      assert.deepEqual(parseCheckoutQuery(id, quantity), { ok: false }, `${id} ${quantity}`);
    }
  });
});

describe('orderRequest (BR-W32)', () => {
  it('builds one line per order', () => {
    assert.deepEqual(orderRequest('web-x', ORDER, 2), {
      customer_ref: 'web-x',
      items: [{ product_id: ORDER, quantity: 2 }],
    });
  });
});
