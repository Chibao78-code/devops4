// Home page, product page and the quantity rules against the real stack and the seed
// (AC-S1-09-03, first part of AC-S1-09-06). FM-0001 is on flash sale at 4.990.000 ₫, 2 per order.
import { expect, test } from '@playwright/test';
import { watchErrors } from './support.ts';

const VND = /^\d{1,3}(\.\d{3})* ₫$/;
const VIETNAM_TIME = /^\d{2}:\d{2} \d{2}\/\d{2}\/\d{4}$/;

test('home page lists the 50 products with Vietnamese prices and images (AC-S1-09-03)', async ({
  page,
  request,
}) => {
  const errors = watchErrors(page);
  await page.goto('/');
  const cards = page.getByTestId('product-card');
  await expect(cards).toHaveCount(50);

  const prices = await page.getByTestId('product-price').allInnerTexts();
  expect(prices).toHaveLength(50);
  for (const price of prices) expect(price.replace(/\s/g, ' ')).toMatch(VND);

  const sources = await page
    .locator('[data-testid="product-card"] img')
    .evaluateAll((images) => images.map((image) => image.getAttribute('src') ?? ''));
  expect(new Set(sources).size).toBe(50);
  for (const src of sources) {
    const res = await request.get(src);
    expect(res.status(), src).toBe(200);
    expect(res.headers()['content-type']).toContain('image/svg+xml');
  }

  const flash = cards.first();
  await expect(flash.getByTestId('product-name')).toHaveText('FlashMart Phone X');
  await expect(flash.getByTestId('flash-sale-badge')).toBeVisible();
  await expect(flash.getByTestId('product-price')).toHaveText('4.990.000 ₫');
  await expect(flash.getByTestId('product-regular-price')).toHaveText('9.990.000 ₫');
  expect(await flash.getByTestId('product-regular-price').evaluate((el) => el.tagName)).toBe('S');
  const ends = (await flash.getByTestId('flash-sale-ends').innerText()).replace(
    'Kết thúc lúc ',
    '',
  );
  expect(ends).toMatch(VIETNAM_TIME);
  await expect(cards.nth(1).getByTestId('flash-sale-badge')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('product page of the flash sale caps the quantity at the sale limit (AC-S1-09-03)', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await page.goto('/');
  const flash = page.getByTestId('product-card').first();
  const id = await flash.getAttribute('data-product-id');
  await flash.getByRole('link').click();
  await expect(page).toHaveURL(`/products/${id}`);
  await expect(page.getByTestId('flash-sale-badge')).toBeVisible();
  await expect(page.getByTestId('product-price')).toHaveText('4.990.000 ₫');
  await expect(page.getByText('Tối đa 2 cái mỗi đơn')).toBeVisible();
  const quantity = page.getByTestId('quantity-input');
  await expect(quantity).toHaveAttribute('max', '2');
  await quantity.fill('5');
  await quantity.blur();
  await expect(quantity).toHaveValue('2');
  await page.getByTestId('buy-button').click();
  await expect(page).toHaveURL(`/checkout?product_id=${id}&quantity=2`);
  expect(errors).toEqual([]);
});

test('checkout brings a quantity from the URL into the allowed range (AC-S1-09-06)', async ({
  page,
}) => {
  await page.goto('/');
  const id = await page.getByTestId('product-card').first().getAttribute('data-product-id');
  await page.goto(`/checkout?product_id=${id}&quantity=3`);
  await expect(page.getByTestId('quantity-input')).toHaveValue('2');
  await expect(page.getByTestId('checkout-total')).toHaveText('9.980.000 ₫');
  await expect(page.getByText('Giá cuối cùng được tính khi đặt hàng.')).toBeVisible();
});
