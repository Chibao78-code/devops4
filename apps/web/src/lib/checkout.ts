// What the checkout page does with the answer of POST /api/orders (docs/specs/S1-09-web.md BR-W33).
import { errorCode, type ApiResult } from './api-client.ts';
import { isObject } from './api-types.ts';
import { isPayUrl, isUuid } from './ids.ts';
import { MAX_ORDER_QUANTITY } from './sale.ts';

export type CheckoutOutcome =
  | { kind: 'redirect'; payUrl: string }
  | { kind: 'quantity_over_limit'; limit: number; message: string; requestId: string }
  | { kind: 'invalid'; message: string; requestId: string }
  | { kind: 'out_of_stock'; message: string; requestId: string }
  | { kind: 'rate_limited'; retryAfterSeconds: number; message: string; requestId: string }
  | { kind: 'payment_unavailable'; orderId: string; message: string; requestId: string }
  | { kind: 'failed'; message: string; requestId: string };

export const MESSAGES = {
  invalid: 'Đơn hàng không hợp lệ',
  outOfStock: 'Sản phẩm đã hết hàng',
  paymentUnavailable:
    'Đã tạo đơn nhưng chưa mở được trang thanh toán. Đơn sẽ tự huỷ sau 15 phút và trả lại hàng; bạn có thể đặt đơn mới.',
  failed: 'Chưa đặt được hàng, vui lòng thử lại.',
} as const;

export const quantityOverLimitMessage = (limit: number) =>
  `Mỗi đơn chỉ được mua tối đa ${limit} cái trong flash sale`;
export const rateLimitedMessage = (seconds: number) =>
  `Bạn đặt hàng quá nhanh, thử lại sau ${seconds} giây`;

/**
 * The query of `/checkout?product_id=…&quantity=…` (BR-W31): a lowercase UUID and a whole number from
 * 1 to 10. Anything else is an invalid link and no api call is made.
 */
export function parseCheckoutQuery(
  productId: string,
  quantity: string,
): { ok: true; productId: string; quantity: number } | { ok: false } {
  if (!isUuid(productId) || !/^\d{1,2}$/.test(quantity)) return { ok: false };
  const value = Number(quantity);
  return value >= 1 && value <= MAX_ORDER_QUANTITY
    ? { ok: true, productId, quantity: value }
    : { ok: false };
}

export interface OrderRequestBody {
  customer_ref: string;
  items: { product_id: string; quantity: number }[];
}

/** One product per order from the web (A-01). */
export function orderRequest(
  customerRef: string,
  productId: string,
  quantity: number,
): OrderRequestBody {
  return { customer_ref: customerRef, items: [{ product_id: productId, quantity }] };
}

export function checkoutOutcome(result: ApiResult): CheckoutOutcome {
  const { requestId } = result;
  const failed = { kind: 'failed', message: MESSAGES.failed, requestId } as const;
  if (result.kind !== 'response') return failed;

  const { status, body } = result;
  const code = errorCode(body);
  if (status === 201) {
    const payUrl = isObject(body) ? body['pay_url'] : undefined;
    // An unexpected pay_url is never followed (spec section 5, case 9).
    return isPayUrl(payUrl) ? { kind: 'redirect', payUrl } : failed;
  }
  if (status === 400 && code === 'quantity_over_limit') {
    const raw = isObject(body) ? body['per_order_limit'] : undefined;
    const limit =
      Number.isInteger(raw) && (raw as number) >= 1
        ? Math.min(raw as number, MAX_ORDER_QUANTITY)
        : 1;
    return {
      kind: 'quantity_over_limit',
      limit,
      message: quantityOverLimitMessage(limit),
      requestId,
    };
  }
  if (status === 400) return { kind: 'invalid', message: MESSAGES.invalid, requestId };
  if (status === 409 && code === 'out_of_stock') {
    return { kind: 'out_of_stock', message: MESSAGES.outOfStock, requestId };
  }
  if (status === 429) {
    const fromBody = isObject(body) ? body['retry_after_seconds'] : undefined;
    const seconds =
      Number.isInteger(fromBody) && (fromBody as number) >= 1
        ? (fromBody as number)
        : (result.retryAfterSeconds ?? 1);
    return {
      kind: 'rate_limited',
      retryAfterSeconds: seconds,
      message: rateLimitedMessage(seconds),
      requestId,
    };
  }
  if (
    (status === 502 && code === 'payment_provider_error') ||
    (status === 504 && code === 'payment_provider_timeout')
  ) {
    const orderId = isObject(body) ? body['order_id'] : undefined;
    // D10: the order exists; link to it. Without a usable order id this is a plain failure.
    if (isUuid(orderId)) {
      return {
        kind: 'payment_unavailable',
        orderId,
        message: MESSAGES.paymentUnavailable,
        requestId,
      };
    }
  }
  return failed;
}
