// Shared helpers of the browser tests: console error capture and a fake api in the browser.
// The fake answers the page's own same-origin /api/* calls through page.route, so the UI can be
// tested against every answer of docs/specs/api-openapi.yaml, the admin routes of S1-08 included.
import type { APIRequestContext, Page, Request, Route } from '@playwright/test';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Console errors and uncaught errors of the page; AC-S1-09-01 expects none. */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

export function sentRequestId(request: Request): string {
  return request.headers()['x-request-id'] ?? '';
}

/** Mailpit of the stack, where the worker delivers the confirmation e-mails (AC-S1-09-01). */
export const MAILPIT_URL = process.env['E2E_MAILPIT_URL'] ?? 'http://127.0.0.1:8025';

/** Number of e-mails in Mailpit whose subject names the order (worker order-paid job). */
export async function mailsAbout(request: APIRequestContext, orderId: string): Promise<number> {
  const res = await request.get(
    `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(orderId)}`,
  );
  if (!res.ok()) throw new Error(`Mailpit answered ${res.status()} at ${MAILPIT_URL}`);
  const body = (await res.json()) as { messages?: { Subject?: string }[] };
  return (body.messages ?? []).filter((message) => message.Subject?.includes(orderId)).length;
}

/**
 * Answers like the api: JSON, `Cache-Control: private, no-store`, the browser's x-request-id echoed,
 * and `request_id` in every error body.
 */
export async function answer(
  route: Route,
  status: number,
  body: object | undefined,
  headers: Record<string, string> = {},
): Promise<void> {
  const requestId = sentRequestId(route.request());
  const payload = status >= 400 ? { ...body, request_id: requestId } : body;
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { 'cache-control': 'private, no-store', 'x-request-id': requestId, ...headers },
    body: payload === undefined ? '' : JSON.stringify(payload),
  });
}

let counter = 0;
/** A new lowercase UUID per call, like the ids of the api. */
export function fakeId(): string {
  counter += 1;
  const tail = `${Date.now().toString(16)}${counter.toString(16)}`.padStart(12, '0').slice(-12);
  return `00000000-0000-4000-8000-${tail}`;
}

export interface FakeProduct {
  id: string;
  sku: string;
  name: string;
  price_vnd: number;
  image_path: string;
  available: number;
  flash_sale: {
    id: string;
    sale_price_vnd: number;
    starts_at: string;
    ends_at: string;
    per_order_limit: number;
  } | null;
  updated_at: string;
}

export function fakeProduct(overrides: Partial<FakeProduct> = {}): FakeProduct {
  return {
    id: fakeId(),
    sku: 'FM-0007',
    name: 'Power Bank Pro',
    price_vnd: 590_000,
    image_path: '/images/products/fm-0007.svg',
    available: 25,
    flash_sale: null,
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

/** A flash sale that runs from an hour ago to an hour from now. */
export function runningSale(
  salePrice: number,
  limit: number,
): NonNullable<FakeProduct['flash_sale']> {
  return {
    id: fakeId(),
    sale_price_vnd: salePrice,
    starts_at: new Date(Date.now() - 3_600_000).toISOString(),
    ends_at: new Date(Date.now() + 3_600_000).toISOString(),
    per_order_limit: limit,
  };
}

export function fakeOrder(
  status: string,
  product: FakeProduct,
  overrides: Record<string, unknown> = {},
) {
  return {
    order_id: fakeId(),
    status,
    total_vnd: product.price_vnd,
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
    paid_at: status === 'paid' ? new Date().toISOString() : null,
    closed_at: null,
    close_reason: null,
    items: [
      {
        product_id: product.id,
        sku: product.sku,
        name: product.name,
        quantity: 1,
        unit_price_vnd: product.price_vnd,
      },
    ],
    ...overrides,
  };
}
