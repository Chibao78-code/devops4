// Admin page rules (docs/specs/S1-09-web.md BR-W61 to BR-W66). The browser checks the input ranges of
// S1-08 sections 2.5 and 2.6 before sending; the api still decides, for example on the current price.
import { errorCode, type ApiResult } from './api-client.ts';
import { isObject } from './api-types.ts';
import { formatVnd } from './format.ts';

export const MAX_PRICE_VND = 20_000_000;
export const MAX_STOCK_DELTA = 1_000_000;
export const MAX_SALE_DAYS = 31;

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

const WHOLE_NUMBER = /^-?\d+$/;

function parseInteger(input: string, min: number, max: number, message: string): Parsed<number> {
  const text = input.trim();
  if (!WHOLE_NUMBER.test(text)) return { ok: false, message };
  const value = Number(text);
  return Number.isSafeInteger(value) && value >= min && value <= max
    ? { ok: true, value }
    : { ok: false, message };
}

export function parsePrice(input: string): Parsed<number> {
  return parseInteger(input, 1, MAX_PRICE_VND, 'Giá phải là số nguyên từ 1 tới 20.000.000');
}

export function parseStockDelta(input: string): Parsed<number> {
  const parsed = parseInteger(
    input,
    -MAX_STOCK_DELTA,
    MAX_STOCK_DELTA,
    'Số lượng thay đổi phải là số nguyên khác 0, từ -1.000.000 tới 1.000.000',
  );
  if (parsed.ok && parsed.value === 0) {
    return { ok: false, message: 'Số lượng thay đổi phải khác 0' };
  }
  return parsed;
}

export function parsePerOrderLimit(input: string): Parsed<number> {
  return parseInteger(input, 1, 10, 'Giới hạn mỗi đơn phải là số nguyên từ 1 tới 10');
}

const LOCAL_DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * A `datetime-local` value read as Vietnam time (UTC+07:00 all year, no daylight saving), as ISO 8601
 * with the offset: `2027-01-05T12:00` gives `2027-01-05T12:00:00+07:00` (BR-W66).
 */
export function vietnamLocalToIso(local: string): string | undefined {
  const match = LOCAL_DATETIME.exec(local.trim());
  if (match === null) return undefined;
  const [, year, month, day, hour, minute, second = '00'] = match;
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}+07:00`;
  return Number.isNaN(Date.parse(iso)) ? undefined : iso;
}

export interface FlashSaleForm {
  productId: string;
  salePrice: string;
  startsAt: string;
  endsAt: string;
  perOrderLimit: string;
}

export interface FlashSaleRequest {
  product_id: string;
  sale_price_vnd: number;
  starts_at: string;
  ends_at: string;
  per_order_limit: number;
}

/** Checks the form like S1-08 BR-A40 (types, ranges, time order); price against price is the api's. */
export function flashSaleRequest(form: FlashSaleForm, now: number): Parsed<FlashSaleRequest> {
  if (form.productId === '') return { ok: false, message: 'Hãy chọn sản phẩm' };
  const price = parseInteger(
    form.salePrice,
    1,
    MAX_PRICE_VND,
    'Giá sale phải là số nguyên từ 1 tới 20.000.000',
  );
  if (!price.ok) return price;
  const startsAt = vietnamLocalToIso(form.startsAt);
  const endsAt = vietnamLocalToIso(form.endsAt);
  if (startsAt === undefined || endsAt === undefined) {
    return { ok: false, message: 'Hãy nhập giờ bắt đầu và kết thúc' };
  }
  const starts = Date.parse(startsAt);
  const ends = Date.parse(endsAt);
  if (starts >= ends) return { ok: false, message: 'Giờ kết thúc phải sau giờ bắt đầu' };
  if (ends <= now) return { ok: false, message: 'Giờ kết thúc phải ở tương lai' };
  if (ends - starts > MAX_SALE_DAYS * 24 * 60 * 60 * 1000) {
    return { ok: false, message: 'Flash sale dài tối đa 31 ngày' };
  }
  const limit = parsePerOrderLimit(form.perOrderLimit);
  if (!limit.ok) return limit;
  return {
    ok: true,
    value: {
      product_id: form.productId,
      sale_price_vnd: price.value,
      starts_at: startsAt,
      ends_at: endsAt,
      per_order_limit: limit.value,
    },
  };
}

export type Tone = 'success' | 'warning' | 'error';

export interface AdminNotice {
  tone: Tone;
  text: string;
  /** Shown for every error (BR-W67, BR-W50). */
  requestId?: string;
}

export const ADMIN_MESSAGES = {
  badCredentials: 'Sai tên đăng nhập hoặc mật khẩu',
  sessionExpired: 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại',
  saved: 'Đã lưu, đang xoá cache',
  savedNotInvalidated: 'Đã lưu nhưng chưa xoá được cache, cần chạy invalidation tay theo runbook',
  nothingChanged: 'Không có gì thay đổi',
  saleCreated: 'Đã tạo flash sale',
  saleOverlap: 'Trùng thời gian với một flash sale khác',
  failed: 'Chưa thực hiện được, vui lòng thử lại.',
  invalidRequest: 'Dữ liệu không hợp lệ',
  notFound: 'Không tìm thấy sản phẩm',
} as const;

export const loginRateLimitedMessage = (seconds: number) =>
  `Đăng nhập sai quá nhiều lần, thử lại sau ${seconds} giây`;
export const stockOutOfRangeMessage = (available: number) => `Chỉ bớt được tối đa ${available} cái`;
export const salePriceNotLowerMessage = (price: number) =>
  `Giá sale phải thấp hơn giá hiện tại ${formatVnd(price)}`;

/** True when the api says the token is no longer valid (BR-W63). */
export function isUnauthorized(result: ApiResult): boolean {
  return result.kind === 'response' && result.status === 401;
}

const integerField = (body: unknown, field: string): number | undefined => {
  const value = isObject(body) ? body[field] : undefined;
  return Number.isInteger(value) ? (value as number) : undefined;
};

/** Notice after `POST /api/admin/login` that did not return 200. */
export function loginFailureNotice(result: ApiResult): AdminNotice {
  const { requestId } = result;
  if (result.kind === 'response' && (result.status === 401 || result.status === 400)) {
    return { tone: 'error', text: ADMIN_MESSAGES.badCredentials, requestId };
  }
  if (result.kind === 'response' && result.status === 429) {
    const seconds =
      integerField(result.body, 'retry_after_seconds') ?? result.retryAfterSeconds ?? 1;
    return { tone: 'error', text: loginRateLimitedMessage(seconds), requestId };
  }
  return { tone: 'error', text: ADMIN_MESSAGES.failed, requestId };
}

/** Notice after `PATCH /api/admin/products/{id}` (BR-W65). */
export function productUpdateNotice(result: ApiResult): AdminNotice {
  const { requestId } = result;
  if (result.kind !== 'response') return { tone: 'error', text: ADMIN_MESSAGES.failed, requestId };
  const { status, body } = result;
  if (status === 200) {
    const cdn = isObject(body) ? body['cdn_invalidation'] : undefined;
    if (cdn === 'queued') return { tone: 'success', text: ADMIN_MESSAGES.saved };
    if (cdn === 'enqueue_failed') {
      return { tone: 'warning', text: ADMIN_MESSAGES.savedNotInvalidated, requestId };
    }
    return { tone: 'success', text: ADMIN_MESSAGES.nothingChanged };
  }
  if (status === 409 && errorCode(body) === 'stock_out_of_range') {
    const available = integerField(body, 'available') ?? 0;
    return { tone: 'error', text: stockOutOfRangeMessage(available), requestId };
  }
  return { tone: 'error', text: commonError(status), requestId };
}

/** Notice after `POST /api/admin/flash-sales` (BR-W66). */
export function flashSaleNotice(result: ApiResult): AdminNotice {
  const { requestId } = result;
  if (result.kind !== 'response') return { tone: 'error', text: ADMIN_MESSAGES.failed, requestId };
  const { status, body } = result;
  if (status === 201) {
    const cdn = isObject(body) ? body['cdn_invalidation'] : undefined;
    return cdn === 'enqueue_failed'
      ? { tone: 'warning', text: ADMIN_MESSAGES.savedNotInvalidated, requestId }
      : { tone: 'success', text: ADMIN_MESSAGES.saleCreated };
  }
  const code = errorCode(body);
  if (status === 409 && code === 'sale_price_not_lower') {
    const price = integerField(body, 'price_vnd');
    return {
      tone: 'error',
      text: price === undefined ? ADMIN_MESSAGES.invalidRequest : salePriceNotLowerMessage(price),
      requestId,
    };
  }
  if (status === 409 && code === 'flash_sale_overlap') {
    return { tone: 'error', text: ADMIN_MESSAGES.saleOverlap, requestId };
  }
  return { tone: 'error', text: commonError(status), requestId };
}

function commonError(status: number): string {
  if (status === 400) return ADMIN_MESSAGES.invalidRequest;
  if (status === 404) return ADMIN_MESSAGES.notFound;
  return ADMIN_MESSAGES.failed;
}
