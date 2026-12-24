// Buyer cases the other specs leave out (audit 22/12/2026, docs/specs/S1-09-web.md BR-W11 to BR-W13,
// BR-W31, BR-W80 to BR-W82): flash sale before, during and after on the browser pages, out of stock,
// markup in api data and in the URL, the back button after the payment page, and the headers of the
// public pages through the gateway, error pages included.
import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import {
  answer,
  fakeId,
  fakeOrder,
  fakeProduct,
  runningSale,
  type FakeProduct,
} from './support.ts';

async function openCheckout(page: Page, product: FakeProduct, quantity = 1): Promise<void> {
  await page.route(`**/api/public/products/${product.id}`, (route) => answer(route, 200, product));
  await page.goto(`/checkout?product_id=${product.id}&quantity=${quantity}`);
  await expect(page.getByTestId('product-name')).toBeVisible();
}

/** Counts the POST /api/orders the page sends; every one is refused, none reaches the api. */
function countOrders(page: Page): () => number {
  let orders = 0;
  void page.route('**/api/orders', async (route) => {
    orders += 1;
    await answer(route, 500, { error: 'internal_error' });
  });
  return () => orders;
}

test('flash sale before, during and after on the checkout (BR-W12, BR-W13)', async ({ page }) => {
  const hour = 3_600_000;
  const upcoming = fakeProduct({
    price_vnd: 590_000,
    flash_sale: {
      ...runningSale(390_000, 2),
      starts_at: new Date(Date.now() + hour).toISOString(),
      ends_at: new Date(Date.now() + 2 * hour).toISOString(),
    },
  });
  await openCheckout(page, upcoming, 5);
  await expect(page.getByTestId('product-price')).toHaveText('590.000 ₫');
  await expect(page.getByTestId('flash-sale-badge')).toHaveCount(0);
  await expect(page.getByTestId('flash-sale-upcoming')).toContainText('390.000 ₫');
  // The sale limit applies only while the sale runs.
  await expect(page.getByTestId('quantity-input')).toHaveValue('5');
  await expect(page.getByTestId('checkout-total')).toHaveText('2.950.000 ₫');

  const running = fakeProduct({ price_vnd: 590_000, flash_sale: runningSale(390_000, 2) });
  await openCheckout(page, running, 5);
  await expect(page.getByTestId('flash-sale-badge')).toBeVisible();
  await expect(page.getByTestId('product-price')).toHaveText('390.000 ₫');
  await expect(page.getByTestId('product-regular-price')).toHaveText('590.000 ₫');
  await expect(page.getByTestId('quantity-input')).toHaveValue('2');
  await expect(page.getByTestId('checkout-total')).toHaveText('780.000 ₫');

  // An old view that still carries a sale that has ended: no sale at all.
  const ended = fakeProduct({
    price_vnd: 590_000,
    flash_sale: {
      ...runningSale(390_000, 2),
      starts_at: new Date(Date.now() - 2 * hour).toISOString(),
      ends_at: new Date(Date.now() - hour).toISOString(),
    },
  });
  await openCheckout(page, ended, 5);
  await expect(page.getByTestId('product-price')).toHaveText('590.000 ₫');
  await expect(page.getByTestId('flash-sale-badge')).toHaveCount(0);
  await expect(page.getByTestId('flash-sale-upcoming')).toHaveCount(0);
  await expect(page.getByTestId('product-regular-price')).toHaveCount(0);
  await expect(page.getByTestId('quantity-input')).toHaveValue('5');
});

test('out of stock: "Hết hàng" and no way to place an order (BR-W11)', async ({ page }) => {
  const orders = countOrders(page);
  await openCheckout(page, fakeProduct({ available: 0 }), 1);
  await expect(page.getByTestId('product-stock')).toHaveText('Hết hàng');
  await expect(page.getByTestId('place-order-button')).toBeDisabled();
  await expect(page.getByTestId('quantity-input')).toBeDisabled();
  await page.getByTestId('place-order-button').click({ force: true });
  await page.waitForTimeout(300);
  expect(orders()).toBe(0);
});

test('markup in api data and in the URL is shown as text, never run (XSS)', async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { pwned: number }).pwned = 0;
  });
  const payload = '<img src=x onerror="window.pwned=1"><script>window.pwned=2</script>';
  const product = fakeProduct({ name: `Áo ${payload}` });
  await page.route('**/api/public/products', (route) =>
    answer(route, 200, { products: [product] }),
  );
  await page.goto('/');
  await expect(page.getByTestId('product-name')).toHaveText(`Áo ${payload}`);

  await openCheckout(page, product);
  await expect(page.getByTestId('product-name')).toHaveText(`Áo ${payload}`);

  const order = fakeOrder('payment_failed', product, { status: `paid${payload}` });
  await page.route(`**/api/orders/${order.order_id}`, (route) => answer(route, 200, order));
  await page.goto(`/orders/${order.order_id}`);
  await expect(page.getByTestId('order-status')).toHaveText(`Trạng thái: paid${payload}`);

  for (const url of [
    `/checkout?product_id=${encodeURIComponent(payload)}&quantity=1`,
    `/checkout?product_id=${fakeId()}&quantity=${encodeURIComponent(payload)}`,
    `/orders/${encodeURIComponent(payload)}`,
    `/products/${encodeURIComponent(payload)}`,
  ]) {
    await page.goto(url);
    await expect(page.locator('main')).toBeVisible();
  }
  await expect(page.locator('main img[src="x"]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { pwned: number }).pwned)).toBe(0);
});

test('back from the payment page: a usable checkout that sends nothing again (BR-W32)', async ({
  page,
  request,
}) => {
  const body = (await (await request.get('/api/public/products')).json()) as {
    products: { id: string; available: number; flash_sale: unknown }[];
  };
  const product = body.products.find((p) => p.flash_sale === null && p.available > 5);
  if (product === undefined) throw new Error('no product without a sale and with stock left');
  const posts: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/orders') posts.push(r.url());
  });
  await page.goto(`/checkout?product_id=${product.id}&quantity=1`);
  await page.getByTestId('place-order-button').click();
  await page.waitForURL(/\/pay\/[0-9a-f-]{36}$/);
  await page.goBack();
  await expect(page).toHaveURL(`/checkout?product_id=${product.id}&quantity=1`);
  await expect(page.getByTestId('place-order-button')).toBeEnabled();
  await expect(page.getByTestId('place-order-button')).toHaveText('Đặt hàng');
  await page.waitForTimeout(500);
  expect(posts).toHaveLength(1);
});

test('public pages through the gateway: cache headers, request id, never a cookie (BR-W80 to BR-W82)', async ({
  request,
}) => {
  const body = (await (await request.get('/api/public/products')).json()) as {
    products: { id: string }[];
  };
  const id = body.products[1]?.id ?? '';
  const NO_STORE = 'private, no-cache, no-store, max-age=0, must-revalidate';
  const cases: [string, number, string][] = [
    ['/', 200, 's-maxage=30, stale-while-revalidate=630'],
    [`/products/${id}`, 200, 's-maxage=600, stale-while-revalidate=60'],
    ['/checkout', 200, NO_STORE],
    [`/orders/${randomUUID()}`, 200, NO_STORE],
    ['/admin', 200, NO_STORE],
    ['/images/products/fm-0001.svg', 200, 'public, max-age=86400'],
    ['/no-such-page', 404, NO_STORE],
    ['/products/not-a-uuid', 404, 's-maxage=600, stale-while-revalidate=60'],
  ];
  for (const [path, status, cacheControl] of cases) {
    const requestId = `e2e-${randomUUID()}`;
    const res = await request.get(path, { headers: { 'x-request-id': requestId } });
    expect(res.status(), path).toBe(status);
    expect(res.headers()['cache-control'], path).toBe(cacheControl);
    expect(res.headers()['x-request-id'], path).toBe(requestId);
    expect(res.headers()['set-cookie'], path).toBeUndefined();
  }
  const internal = await request.post('/internal/revalidate', { data: { tags: [] } });
  expect(internal.status()).toBe(404);
  expect(internal.headers()['cache-control']).toBe('no-store');
});
