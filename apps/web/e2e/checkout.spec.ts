// Checkout against a fake api in the browser (docs/specs/S1-09-web.md BR-W31 to BR-W33, AC-S1-09-04,
// AC-S1-09-06, AC-S1-09-07): every answer of POST /api/orders and what the page does with it.
import { expect, test, type Page } from '@playwright/test';
import { answer, fakeId, fakeProduct, sentRequestId, type FakeProduct } from './support.ts';

async function openCheckout(page: Page, product: FakeProduct, quantity = 1): Promise<void> {
  await page.route(`**/api/public/products/${product.id}`, (route) => answer(route, 200, product));
  await page.goto(`/checkout?product_id=${product.id}&quantity=${quantity}`);
  await expect(page.getByTestId('place-order-button')).toBeEnabled();
}

/** Places the order with the fake answer and returns the x-request-id the browser sent. */
async function placeOrder(
  page: Page,
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<string> {
  let sent = '';
  await page.route('**/api/orders', async (route) => {
    sent = sentRequestId(route.request());
    await answer(route, status, body, headers);
  });
  await page.getByTestId('place-order-button').click();
  await expect(page.getByTestId('error-message')).toBeVisible();
  return sent;
}

test('a quantity over the flash sale limit is brought back to the limit (AC-S1-09-06)', async ({
  page,
}) => {
  // The page still shows no sale (old data); the api knows better.
  const product = fakeProduct();
  await openCheckout(page, product, 3);
  await expect(page.getByTestId('quantity-input')).toHaveValue('3');
  const sent = await placeOrder(page, 400, {
    error: 'quantity_over_limit',
    product_id: product.id,
    per_order_limit: 2,
  });
  await expect(page.getByTestId('error-message')).toHaveText(
    'Mỗi đơn chỉ được mua tối đa 2 cái trong flash sale',
  );
  await expect(page.getByTestId('request-id')).toHaveText(sent);
  await expect(page.getByTestId('quantity-input')).toHaveValue('2');
});

test('out of stock at order time explains it and links back to the product (AC-S1-09-04)', async ({
  page,
}) => {
  const product = fakeProduct();
  await openCheckout(page, product);
  const sent = await placeOrder(page, 409, { error: 'out_of_stock', product_id: product.id });
  await expect(page.getByTestId('error-message')).toHaveText('Sản phẩm đã hết hàng');
  await expect(page.getByTestId('request-id')).toHaveText(sent);
  await expect(page.getByRole('link', { name: 'Xem lại sản phẩm' })).toHaveAttribute(
    'href',
    `/products/${product.id}`,
  );
  await expect(page).toHaveURL(/\/checkout\?/);
});

test('rate limited: says how long to wait and keeps the button off meanwhile (AC-S1-09-06)', async ({
  page,
}) => {
  await openCheckout(page, fakeProduct());
  const sent = await placeOrder(
    page,
    429,
    { error: 'rate_limited', limit: 'customer', retry_after_seconds: 2 },
    { 'retry-after': '2' },
  );
  await expect(page.getByTestId('error-message')).toHaveText(
    'Bạn đặt hàng quá nhanh, thử lại sau 2 giây',
  );
  await expect(page.getByTestId('request-id')).toHaveText(sent);
  await expect(page.getByTestId('place-order-button')).toBeDisabled();
  await expect(page.getByTestId('place-order-button')).toBeEnabled({ timeout: 5_000 });
});

for (const [status, code] of [
  [502, 'payment_provider_error'],
  [504, 'payment_provider_timeout'],
] as const) {
  test(`order created but no payment page (${status} ${code}) links to the order (AC-S1-09-07)`, async ({
    page,
  }) => {
    await openCheckout(page, fakeProduct());
    const orderId = fakeId();
    const sent = await placeOrder(page, status, { error: code, order_id: orderId });
    await expect(page.getByTestId('error-message')).toContainText(
      'Đã tạo đơn nhưng chưa mở được trang thanh toán',
    );
    await expect(page.getByTestId('request-id')).toHaveText(sent);
    await expect(page.getByTestId('order-link')).toHaveAttribute('href', `/orders/${orderId}`);
  });
}

test('a pay_url outside this site is never followed (spec section 5, case 9)', async ({ page }) => {
  await openCheckout(page, fakeProduct());
  await placeOrder(page, 201, {
    order_id: fakeId(),
    status: 'pending_payment',
    total_vnd: 590_000,
    expires_at: new Date().toISOString(),
    pay_url: `https://evil.example/pay/${fakeId()}`,
  });
  await expect(page.getByTestId('error-message')).toHaveText(
    'Chưa đặt được hàng, vui lòng thử lại.',
  );
  await expect(page).toHaveURL(/\/checkout\?/);
});

test('no answer at all: the request id the browser sent is shown (BR-W50)', async ({ page }) => {
  await openCheckout(page, fakeProduct());
  let sent = '';
  await page.route('**/api/orders', async (route) => {
    sent = sentRequestId(route.request());
    await route.abort('connectionreset');
  });
  await page.getByTestId('place-order-button').click();
  await expect(page.getByTestId('error-message')).toHaveText(
    'Chưa đặt được hàng, vui lòng thử lại.',
  );
  await expect(page.getByTestId('request-id')).toHaveText(sent);
  expect(sent).toMatch(/^[0-9a-f-]{36}$/);
});

test('one click sends exactly one order request (BR-W32)', async ({ page }) => {
  const product = fakeProduct();
  await openCheckout(page, product);
  const bodies: unknown[] = [];
  await page.route('**/api/orders', async (route) => {
    bodies.push(route.request().postDataJSON());
    await new Promise((resolve) => setTimeout(resolve, 500));
    await answer(route, 409, { error: 'out_of_stock', product_id: product.id });
  });
  const button = page.getByTestId('place-order-button');
  await button.click();
  await expect(button).toBeDisabled();
  await button.click({ force: true });
  await expect(page.getByTestId('error-message')).toBeVisible();
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ items: [{ product_id: product.id, quantity: 1 }] });
});

test('an invalid link and an unknown product never place an order (BR-W31)', async ({ page }) => {
  const apiCalls: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) apiCalls.push(request.url());
  });
  await page.goto('/checkout?product_id=abc&quantity=1');
  await expect(page.getByTestId('error-message')).toHaveText('Liên kết không hợp lệ');
  await page.goto(`/checkout?product_id=${fakeId()}&quantity=11`);
  await expect(page.getByTestId('error-message')).toHaveText('Liên kết không hợp lệ');
  expect(apiCalls).toEqual([]);

  const missing = fakeId();
  await page.route(`**/api/public/products/${missing}`, (route) =>
    answer(route, 404, { error: 'product_not_found' }),
  );
  await page.goto(`/checkout?product_id=${missing}&quantity=1`);
  await expect(page.getByTestId('error-message')).toHaveText('Không tìm thấy sản phẩm');
  await expect(page.getByTestId('place-order-button')).toHaveCount(0);
});
