// Run with the api stopped and everything else up (project "api-down"):
//   npm run test:e2e:api-down -w @flashmart/web
// AC-S1-09-08: a browser call gets the 502 of Caddy, the page shows its request id.
// AC-S1-09-09: the server render of a product page fails, the error page shows the request id.
import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

test('order page shows the request id of the 502 answered by Caddy (AC-S1-09-08)', async ({
  page,
}) => {
  const orderId = randomUUID();
  const response = page.waitForResponse(`**/api/orders/${orderId}`);
  await page.goto(`/orders/${orderId}`);
  const failed = await response;
  expect(failed.status()).toBe(502);
  expect(failed.headers()['cache-control']).toContain('no-store');
  const requestId = failed.headers()['x-request-id'] ?? '';
  expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
  await expect(page.getByTestId('error-message')).toHaveText('Chưa tải được đơn hàng.');
  await expect(page.getByTestId('request-id')).toHaveText(requestId);
  await expect(page.getByRole('button', { name: 'Thử lại' })).toBeVisible();
});

test('a product page that cannot be rendered answers 500 and shows the request id (AC-S1-09-09)', async ({
  page,
}) => {
  const requestId = `e2e-${randomUUID()}`;
  await page.setExtraHTTPHeaders({ 'x-request-id': requestId });
  // A product id this web has never rendered, so no cached page can be served.
  const response = await page.goto(`/products/${randomUUID()}`);
  expect(response?.status()).toBe(500);
  expect(response?.headers()['cache-control']).toContain('no-store');
  expect(response?.headers()['x-request-id']).toBe(requestId);
  await expect(page.getByTestId('error-message')).toHaveText('Đã có lỗi xảy ra, vui lòng thử lại.');
  await expect(page.getByTestId('request-id')).toHaveText(requestId);
});
