// Order page against a fake api in the browser (docs/specs/S1-09-web.md BR-W40 to BR-W44, section
// 4.2, AC-S1-09-08): statuses, polling every 2 s at most 60 times, errors with the request id.
import { expect, test, type Page } from '@playwright/test';
import { answer, fakeId, fakeOrder, fakeProduct } from './support.ts';

const T0 = new Date('2027-01-05T05:00:00Z');

/** Serves the order from `next()` and counts the calls. */
async function serveOrder(
  page: Page,
  orderId: string,
  next: (call: number) => { status: number; body: Record<string, unknown> },
): Promise<() => number> {
  let calls = 0;
  await page.route(`**/api/orders/${orderId}`, async (route) => {
    calls += 1;
    const { status, body } = next(calls);
    await answer(route, status, body);
  });
  return () => calls;
}

/** Fake timers from the start, paused, so each poll is one runFor(2000). */
async function freezeTime(page: Page): Promise<void> {
  await page.clock.install({ time: T0 });
  await page.clock.pauseAt(new Date(T0.getTime() + 1_000));
}

test('shows each status with its text, lines and total (BR-W41, BR-W44)', async ({ page }) => {
  const product = fakeProduct({ name: 'Smart Watch Lite', price_vnd: 1_990_000 });
  const views: [string, string, string | RegExp][] = [
    ['paid', 'Đã thanh toán', 'Email xác nhận được gửi tới hộp thư giả lập'],
    ['expired', 'Đơn đã hết hạn', 'Quá 15 phút chưa thanh toán'],
    ['payment_failed', 'Thanh toán thất bại', 'Bạn có thể đặt đơn mới'],
    ['refunded', 'Trạng thái: refunded', /Tổng tiền/],
  ];
  for (const [status, title, detail] of views) {
    const order = fakeOrder(status, product);
    await serveOrder(page, order.order_id, () => ({ status: 200, body: order }));
    await page.goto(`/orders/${order.order_id}`);
    const element = page.getByTestId('order-status');
    await expect(element).toHaveAttribute('data-status', status);
    await expect(element).toHaveText(title);
    await expect(page.getByText(detail)).toBeVisible();
    await expect(page.getByTestId('order-total')).toHaveText('1.990.000 ₫');
    await expect(page.getByText('Smart Watch Lite × 1')).toBeVisible();
  }
});

test('polls a pending order until it is paid (BR-W42)', async ({ page }) => {
  const product = fakeProduct();
  const pending = fakeOrder('pending_payment', product);
  const calls = await serveOrder(page, pending.order_id, (call) => ({
    status: 200,
    body: call < 3 ? pending : { ...pending, status: 'paid', paid_at: new Date().toISOString() },
  }));
  await freezeTime(page);
  await page.goto(`/orders/${pending.order_id}`);
  const status = page.getByTestId('order-status');
  await expect(status).toHaveAttribute('data-status', 'pending_payment');
  await expect(
    page.getByText('Nếu bạn vừa thanh toán, trang sẽ tự cập nhật sau vài giây.'),
  ).toBeVisible();
  for (let poll = 1; poll <= 2; poll++) {
    await page.clock.runFor(2_000);
    await expect.poll(calls).toBe(1 + poll);
  }
  await expect(status).toHaveAttribute('data-status', 'paid');
  await page.clock.runFor(10_000);
  expect(calls()).toBe(3);
});

test('a failed poll keeps the order on screen and shows its request id (BR-W43)', async ({
  page,
}) => {
  const pending = fakeOrder('pending_payment', fakeProduct());
  const calls = await serveOrder(page, pending.order_id, (call) =>
    call === 2
      ? { status: 502, body: { error: 'bad_gateway' } }
      : { status: 200, body: call < 3 ? pending : { ...pending, status: 'paid' } },
  );
  await freezeTime(page);
  await page.goto(`/orders/${pending.order_id}`);
  await expect(page.getByTestId('order-status')).toHaveAttribute('data-status', 'pending_payment');
  await page.clock.runFor(2_000);
  await expect.poll(calls).toBe(2);
  await expect(page.getByTestId('poll-error')).toContainText('Chưa cập nhật được trạng thái');
  await expect(page.getByTestId('poll-error').getByTestId('request-id')).toHaveText(
    /^[0-9a-f-]{36}$/,
  );
  await expect(page.getByTestId('order-status')).toHaveAttribute('data-status', 'pending_payment');
  await page.clock.runFor(2_000);
  await expect(page.getByTestId('order-status')).toHaveAttribute('data-status', 'paid');
  await expect(page.getByTestId('poll-error')).toHaveCount(0);
});

test('stops after 60 polls and polls 60 more on "Kiểm tra lại" (BR-W42, section 5 case 7)', async ({
  page,
}) => {
  const pending = fakeOrder('pending_payment', fakeProduct());
  const calls = await serveOrder(page, pending.order_id, () => ({ status: 200, body: pending }));
  await freezeTime(page);
  await page.goto(`/orders/${pending.order_id}`);
  await expect(page.getByTestId('order-status')).toHaveAttribute('data-status', 'pending_payment');
  for (let poll = 1; poll <= 60; poll++) {
    await page.clock.runFor(2_000);
    await expect.poll(calls).toBe(1 + poll);
  }
  await page.clock.runFor(30_000);
  expect(calls()).toBe(61);
  await expect(page.getByText('Chưa nhận được xác nhận thanh toán')).toBeVisible();
  await page.getByTestId('order-recheck-button').click();
  await page.clock.runFor(2_000);
  await expect.poll(calls).toBe(62);
});

test('pauses polling while the tab is hidden (BR-W42)', async ({ page }) => {
  const pending = fakeOrder('pending_payment', fakeProduct());
  const calls = await serveOrder(page, pending.order_id, () => ({ status: 200, body: pending }));
  await freezeTime(page);
  await page.goto(`/orders/${pending.order_id}`);
  await expect(page.getByTestId('order-status')).toHaveAttribute('data-status', 'pending_payment');
  const setVisibility = (state: 'hidden' | 'visible') =>
    page.evaluate((value) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);

  await setVisibility('hidden');
  await page.clock.runFor(20_000);
  expect(calls()).toBe(1);
  await setVisibility('visible');
  await page.clock.runFor(2_000);
  await expect.poll(calls).toBe(2);
});

test('first load failing shows the request id, "Thử lại" loads the order (AC-S1-09-08)', async ({
  page,
}) => {
  const order = fakeOrder('paid', fakeProduct());
  let down = true;
  await page.route(`**/api/orders/${order.order_id}`, async (route) => {
    // What Caddy answers when the api is down (S1-10-gateway.md BR-G50).
    if (down) await answer(route, 502, { error: 'bad_gateway' });
    else await answer(route, 200, order);
  });
  const response = page.waitForResponse(`**/api/orders/${order.order_id}`);
  await page.goto(`/orders/${order.order_id}`);
  const failed = await response;
  await expect(page.getByTestId('error-message')).toHaveText('Chưa tải được đơn hàng.');
  await expect(page.getByTestId('request-id')).toHaveText(
    (await failed.headerValue('x-request-id')) ?? '',
  );
  down = false;
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('order-status')).toHaveAttribute('data-status', 'paid');
});

test('unknown and malformed order ids show "Không tìm thấy đơn hàng" (BR-W40, BR-W43)', async ({
  page,
}) => {
  const missing = fakeId();
  const calls = await serveOrder(page, missing, () => ({
    status: 404,
    body: { error: 'order_not_found' },
  }));
  await page.goto(`/orders/${missing}`);
  await expect(page.getByTestId('error-message')).toHaveText('Không tìm thấy đơn hàng');
  expect(calls()).toBe(1);

  const apiCalls: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) apiCalls.push(request.url());
  });
  await page.goto('/orders/khong-phai-uuid');
  await expect(page.getByTestId('error-message')).toHaveText('Không tìm thấy đơn hàng');
  expect(apiCalls).toEqual([]);
});
