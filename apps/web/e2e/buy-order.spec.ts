// Buy one order in a browser against the real stack (AC-S1-09-01, AC-S1-09-02): home page, product
// page, checkout, the payment page of payment-mock, then the order page until the callback lands.
import { expect, test, type Page } from '@playwright/test';
import { mailsAbout, UUID, watchErrors } from './support.ts';

const CUSTOMER_REF = /^web-[0-9a-f-]{36}$/;

interface Bought {
  productId: string;
  orderId: string;
  customerRef: string;
}

/** From a fresh browser: open /, pick FM-0002 (a regular product), buy one and reach /pay/. */
async function buyOne(page: Page): Promise<Omit<Bought, 'orderId'>> {
  await page.goto('/');
  const cards = page.getByTestId('product-card');
  await expect(cards).toHaveCount(50);
  const card = cards.nth(1);
  const productId = (await card.getAttribute('data-product-id')) ?? '';
  expect(productId).toMatch(UUID);
  await card.getByRole('link').click();
  await expect(page).toHaveURL(`/products/${productId}`);
  await expect(page.getByTestId('quantity-input')).toHaveValue('1');

  await page.getByTestId('buy-button').click();
  await expect(page).toHaveURL(`/checkout?product_id=${productId}&quantity=1`);
  await expect(page.getByTestId('place-order-button')).toBeEnabled();
  const orderRequest = page.waitForRequest(
    (request) => request.method() === 'POST' && new URL(request.url()).pathname === '/api/orders',
  );
  await page.getByTestId('place-order-button').click();
  const sent = (await orderRequest).postDataJSON() as { customer_ref: string; items: unknown };
  await page.waitForURL(/\/pay\/[0-9a-f-]{36}$/);

  const customerRef =
    (await page.evaluate(() => localStorage.getItem('flashmart.customer_ref'))) ?? '';
  expect(customerRef).toMatch(CUSTOMER_REF);
  expect(sent.customer_ref).toBe(customerRef);
  expect(sent.items).toEqual([{ product_id: productId, quantity: 1 }]);
  return { productId, customerRef };
}

async function orderIdOf(page: Page): Promise<string> {
  await page.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
  return new URL(page.url()).pathname.split('/').at(-1) ?? '';
}

test.describe('buy one order (AC-S1-09-01)', () => {
  for (const run of [1, 2, 3]) {
    test(`pays from a fresh browser and sees the order paid, run ${run}`, async ({
      page,
      request,
    }) => {
      const errors = watchErrors(page);
      const bought = await buyOne(page);
      await page.getByRole('button', { name: 'Thanh toán thành công' }).click();
      const orderId = await orderIdOf(page);

      const status = page.getByTestId('order-status');
      await expect(status).toHaveAttribute('data-status', 'paid', { timeout: 30_000 });
      await expect(status).toHaveText('Đã thanh toán');
      await expect(page.getByTestId('order-id')).toHaveText(orderId);
      // The worker sends one confirmation (order-paid, then email) to Mailpit.
      await expect.poll(() => mailsAbout(request, orderId), { timeout: 30_000 }).toBe(1);
      // For the database checks of the report (customer_ref and stock of the order).
      console.log(JSON.stringify({ run, ...bought, orderId } satisfies Bought & { run: number }));
      expect(errors).toEqual([]);
    });
  }
});

test.describe('failed payment (AC-S1-09-02)', () => {
  test('shows the order as failed and offers the product again', async ({ page, request }) => {
    const errors = watchErrors(page);
    const bought = await buyOne(page);
    await page.getByRole('button', { name: 'Thanh toán thất bại' }).click();
    const orderId = await orderIdOf(page);

    const status = page.getByTestId('order-status');
    await expect(status).toHaveAttribute('data-status', 'payment_failed', { timeout: 30_000 });
    await expect(status).toHaveText('Thanh toán thất bại');
    await expect(page.getByRole('link', { name: 'Về trang sản phẩm' })).toHaveAttribute(
      'href',
      `/products/${bought.productId}`,
    );
    // No confirmation for a failed payment; give the worker time to (wrongly) send one.
    await page.waitForTimeout(3_000);
    expect(await mailsAbout(request, orderId)).toBe(0);
    console.log(JSON.stringify({ failed: true, ...bought, orderId }));
    expect(errors).toEqual([]);
  });
});
