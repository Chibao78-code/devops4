// Admin UI against the real admin api of the stack (S1-08): AC-S1-09-12, AC-S1-09-13 and AC-S1-09-17 end
// to end, the worker included for the cache invalidation. Needs the password of the admin user that
// the seed upserted from ADMIN_PASSWORD_HASH: E2E_ADMIN_PASSWORD. The spec logs in 4 times, under the
// default RATE_LIMIT_LOGIN_PER_IP of 5 per minute. It uses FM-0046 to FM-0048 and puts the price and
// the stock back; the flash sales it creates start 3 days later and last one minute.
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const PASSWORD = process.env['E2E_ADMIN_PASSWORD'] ?? '';
const SESSION_KEY = 'flashmart.admin.session';

test.beforeAll(() => {
  if (PASSWORD === '') {
    throw new Error('set E2E_ADMIN_PASSWORD to the password of the admin user of the seed');
  }
});

async function logIn(page: Page, password = PASSWORD): Promise<void> {
  await page.getByTestId('admin-username').fill('admin');
  await page.getByTestId('admin-password').fill(password);
  await page.getByTestId('admin-login-button').click();
}

const row = (page: Page, sku: string) =>
  page.locator(`[data-testid="admin-product-row"][data-sku="${sku}"]`);

const amount = (text: string) => Number(text.replace(/\D/g, ''));

async function productId(request: APIRequestContext, sku: string): Promise<string> {
  const body = (await (await request.get('/api/public/products')).json()) as {
    products: { id: string; sku: string }[];
  };
  const product = body.products.find((p) => p.sku === sku);
  if (product === undefined) throw new Error(`${sku} is not in the catalog`);
  return product.id;
}

/** `datetime-local` value in Vietnam time, `minutes` from now, on a whole minute. */
function vietnamLocal(minutes: number): string {
  const at = Math.floor((Date.now() + minutes * 60_000) / 60_000) * 60_000;
  return new Date(at + 7 * 3_600_000).toISOString().slice(0, 16);
}

test('logs in with the real api, no cookie, one tab only, logs out (AC-S1-09-12)', async ({
  page,
  context,
}) => {
  const urls: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  const admin = await page.goto('/admin');
  expect(admin?.headers()['cache-control']).toContain('no-store');
  expect(admin?.headers()['x-frame-options']).toBe('DENY');

  await logIn(page, 'not-the-password');
  await expect(page.getByTestId('admin-message')).toHaveText('Sai tên đăng nhập hoặc mật khẩu');
  await expect(page.getByTestId('request-id')).toHaveText(/^[0-9a-f-]{36}$/);
  await expect(page.getByTestId('admin-password')).toHaveValue('');

  const login = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/admin/login');
  await logIn(page);
  expect((await login).headers()['set-cookie']).toBeUndefined();
  await expect(page.getByTestId('admin-product-row')).toHaveCount(50);
  expect(await page.evaluate(() => document.cookie)).toBe('');
  const session = JSON.parse(
    (await page.evaluate((key) => sessionStorage.getItem(key), SESSION_KEY)) ?? '{}',
  ) as { token?: string; expires_at?: string };
  expect(session.token).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
  expect(Date.parse(session.expires_at ?? '') - Date.now()).toBeLessThanOrEqual(15 * 60_000);
  const local = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(local).not.toContain(session.token ?? '');

  await page.reload();
  await expect(page.getByTestId('admin-product-row')).toHaveCount(50);
  const other = await context.newPage();
  await other.goto('/admin');
  await expect(other.getByTestId('admin-login-form')).toBeVisible();
  await other.close();

  await page.getByTestId('admin-logout-button').click();
  await expect(page.getByTestId('admin-login-form')).toBeVisible();
  expect(await page.evaluate((key) => sessionStorage.getItem(key), SESSION_KEY)).toBeNull();
  for (const url of [...urls, page.url()]) expect(url).not.toContain(session.token ?? '');
});

test('a new price reaches the cached product page within 15 s (AC-S1-09-13)', async ({
  page,
  request,
}) => {
  const id = await productId(request, 'FM-0046');
  const shown = async () => {
    const html = await (await request.get(`/products/${id}`)).text();
    return amount(/data-testid="product-price">([^<]+)</.exec(html)?.[1] ?? '');
  };
  const before = await shown();
  expect(await shown()).toBe(before);

  await page.goto('/admin');
  await logIn(page);
  const target = row(page, 'FM-0046');
  await expect(target.getByTestId('admin-product-price')).toHaveText(/₫/);
  expect(amount(await target.getByTestId('admin-product-price').innerText())).toBe(before);
  const changed = before + 10_000;
  try {
    await target.getByTestId('admin-price-input').fill(String(changed));
    await target.getByTestId('admin-price-save').click();
    await expect(page.getByTestId('admin-message')).toHaveText('Đã lưu, đang xoá cache');
    await expect(target.getByTestId('admin-product-price')).toHaveText(
      new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(changed),
    );
    // The worker revalidates product:{id}; no waiting for the 600 s of the ISR cache.
    await expect.poll(shown, { timeout: 15_000, intervals: [500] }).toBe(changed);
  } finally {
    await target.getByTestId('admin-price-input').fill(String(before));
    await target.getByTestId('admin-price-save').click();
    await expect(page.getByTestId('admin-message')).toHaveText('Đã lưu, đang xoá cache');
  }
  await expect.poll(shown, { timeout: 15_000, intervals: [500] }).toBe(before);
});

test('stock changes and flash sales follow the real rules (AC-S1-09-17)', async ({ page }) => {
  await page.goto('/admin');
  await logIn(page);
  const x = row(page, 'FM-0047');
  const available = Number(await x.getByTestId('admin-product-available').innerText());
  const initial = Number(await x.getByTestId('admin-product-initial').innerText());

  await x.getByTestId('admin-stock-delta').fill('+5');
  await x.getByTestId('admin-stock-save').click();
  await expect(page.getByTestId('admin-message')).toHaveText('Đã lưu, đang xoá cache');
  await expect(x.getByTestId('admin-product-available')).toHaveText(String(available + 5));
  await expect(x.getByTestId('admin-product-initial')).toHaveText(String(initial + 5));

  await x.getByTestId('admin-stock-delta').fill(String(-(available + 6)));
  await x.getByTestId('admin-stock-save').click();
  await expect(page.getByTestId('admin-message')).toHaveText(
    `Chỉ bớt được tối đa ${available + 5} cái`,
  );
  await expect(page.getByTestId('request-id')).toHaveText(/^[0-9a-f-]{36}$/);

  await x.getByTestId('admin-stock-delta').fill('-5');
  await x.getByTestId('admin-stock-save').click();
  await expect(x.getByTestId('admin-product-available')).toHaveText(String(available));

  const price = amount(await x.getByTestId('admin-product-price').innerText());
  const xId = await page
    .getByTestId('admin-sale-product')
    .locator('option', { hasText: 'FM-0047' })
    .getAttribute('value');
  const createSale = async (productId: string, salePrice: number) => {
    await page.getByTestId('admin-sale-product').selectOption(productId);
    await page.getByTestId('admin-sale-price').fill(String(salePrice));
    await page.getByTestId('admin-sale-starts').fill(vietnamLocal(3 * 24 * 60));
    await page.getByTestId('admin-sale-ends').fill(vietnamLocal(3 * 24 * 60 + 1));
    await page.getByTestId('admin-sale-limit').fill('2');
    await page.getByTestId('admin-sale-submit').click();
  };

  const salesBefore = await x.getByTestId('admin-product-sales').innerText();
  await createSale(xId ?? '', Math.floor(price / 2));
  await expect(page.getByTestId('admin-message')).toHaveText('Đã tạo flash sale');
  await expect(x.getByTestId('admin-product-sales')).not.toHaveText(salesBefore);

  await createSale(xId ?? '', Math.floor(price / 3));
  await expect(page.getByTestId('admin-message')).toHaveText(
    'Trùng thời gian với một flash sale khác',
  );
  await expect(page.getByTestId('request-id')).toHaveText(/^[0-9a-f-]{36}$/);

  const y = row(page, 'FM-0048');
  const yPrice = amount(await y.getByTestId('admin-product-price').innerText());
  const yId = await page
    .getByTestId('admin-sale-product')
    .locator('option', { hasText: 'FM-0048' })
    .getAttribute('value');
  await createSale(yId ?? '', yPrice);
  await expect(page.getByTestId('admin-message')).toHaveText(
    `Giá sale phải thấp hơn giá hiện tại ${new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(yPrice)}`,
  );
  await expect(page.getByTestId('request-id')).toHaveText(/^[0-9a-f-]{36}$/);
});
