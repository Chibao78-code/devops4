// Admin UI against a fake admin api in the browser (docs/specs/S1-09-web.md BR-W60 to BR-W67,
// AC-S1-09-12, AC-S1-09-13, AC-S1-09-17). The real admin api (S1-08) follows docs/specs/api-openapi.yaml;
// this fake keeps its state in memory and answers the same shapes.
import { expect, test, type Page, type Request } from '@playwright/test';
import { answer, fakeId } from './support.ts';

const PASSWORD = 'correct-horse-battery-staple';
const SESSION_KEY = 'flashmart.admin.session';

interface Sale {
  id: string;
  product_id: string;
  sale_price_vnd: number;
  starts_at: string;
  ends_at: string;
  per_order_limit: number;
}

interface Row {
  id: string;
  sku: string;
  name: string;
  price_vnd: number;
  initial: number;
  available: number;
  updated_at: string;
  flash_sales: Sale[];
}

class FakeAdminApi {
  readonly token = `eyJhbGciOiJIUzI1NiJ9.${fakeId()}.signature`;
  readonly products: Row[] = Array.from({ length: 50 }, (_, index) => ({
    id: fakeId(),
    sku: `FM-${String(index + 1).padStart(4, '0')}`,
    name: `Product ${index + 1}`,
    price_vnd: 590_000,
    initial: 10,
    available: 10,
    updated_at: new Date().toISOString(),
    flash_sales: [],
  }));
  readonly requests: Request[] = [];
  expiresAt = () => new Date(Date.now() + 15 * 60_000).toISOString();
  cdn = 'queued';

  async install(page: Page): Promise<void> {
    await page.route('**/api/admin/**', async (route) => {
      const request = route.request();
      this.requests.push(request);
      const path = new URL(request.url()).pathname;
      const method = request.method();
      if (path === '/api/admin/login' && method === 'POST') {
        const body = request.postDataJSON() as { username?: string; password?: string };
        if (body.username === 'admin' && body.password === PASSWORD) {
          await answer(route, 200, {
            token: this.token,
            token_type: 'Bearer',
            expires_at: this.expiresAt(),
          });
        } else {
          await answer(route, 401, { error: 'invalid_credentials' });
        }
        return;
      }
      if (request.headers()['authorization'] !== `Bearer ${this.token}`) {
        await answer(route, 401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' });
        return;
      }
      if (path === '/api/admin/products' && method === 'GET') {
        await answer(route, 200, { products: this.products });
        return;
      }
      const patch = /^\/api\/admin\/products\/([^/]+)$/.exec(path);
      const product = this.products.find((p) => p.id === patch?.[1]);
      if (patch !== null && method === 'PATCH' && product !== undefined) {
        const body = request.postDataJSON() as { price_vnd?: number; stock_delta?: number };
        const changed: string[] = [];
        if (body.stock_delta !== undefined) {
          if (product.available + body.stock_delta < 0) {
            await answer(route, 409, { error: 'stock_out_of_range', available: product.available });
            return;
          }
          product.initial += body.stock_delta;
          product.available += body.stock_delta;
          changed.push('stock');
        }
        if (body.price_vnd !== undefined && body.price_vnd !== product.price_vnd) {
          product.price_vnd = body.price_vnd;
          changed.push('price_vnd');
        }
        await answer(route, 200, {
          ...product,
          changed,
          cdn_invalidation: changed.length === 0 ? 'not_needed' : this.cdn,
        });
        return;
      }
      if (path === '/api/admin/flash-sales' && method === 'POST') {
        const body = request.postDataJSON() as Omit<Sale, 'id'>;
        const target = this.products.find((p) => p.id === body.product_id);
        if (target === undefined) {
          await answer(route, 404, { error: 'product_not_found' });
        } else if (body.sale_price_vnd >= target.price_vnd) {
          await answer(route, 409, { error: 'sale_price_not_lower', price_vnd: target.price_vnd });
        } else {
          const overlap = target.flash_sales.find(
            (s) =>
              Date.parse(s.starts_at) < Date.parse(body.ends_at) &&
              Date.parse(s.ends_at) > Date.parse(body.starts_at),
          );
          if (overlap !== undefined) {
            await answer(route, 409, { error: 'flash_sale_overlap', flash_sale_id: overlap.id });
          } else {
            const sale = { id: fakeId(), ...body };
            target.flash_sales.push(sale);
            await answer(route, 201, { ...sale, cdn_invalidation: 'scheduled' });
          }
        }
        return;
      }
      await answer(route, 404, { error: 'not_found' });
    });
  }
}

/** `datetime-local` value `minutes` from now, in Vietnam time. */
function vietnamLocal(minutes: number): string {
  const shifted = new Date(Date.now() + minutes * 60_000 + 7 * 3_600_000);
  return shifted.toISOString().slice(0, 16);
}

async function logIn(page: Page, password = PASSWORD): Promise<void> {
  await page.getByTestId('admin-username').fill('admin');
  await page.getByTestId('admin-password').fill(password);
  await page.getByTestId('admin-login-button').click();
}

const row = (page: Page, sku: string) =>
  page.locator(`[data-testid="admin-product-row"][data-sku="${sku}"]`);

test('logs in without cookies, keeps the session per tab, expires and logs out (AC-S1-09-12)', async ({
  page,
  context,
}) => {
  const api = new FakeAdminApi();
  await api.install(page);
  const urls: string[] = [];
  page.on('request', (request) => urls.push(request.url()));

  await page.goto('/admin');
  await expect(page.getByTestId('admin-login-form')).toBeVisible();
  await logIn(page, 'wrong-password');
  await expect(page.getByTestId('admin-message')).toHaveText('Sai tên đăng nhập hoặc mật khẩu');
  await expect(page.getByTestId('request-id')).toBeVisible();
  await expect(page.getByTestId('admin-password')).toHaveValue('');

  await logIn(page);
  await expect(page.getByTestId('admin-product-row')).toHaveCount(50);
  expect(await page.evaluate(() => document.cookie)).toBe('');
  const local = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(local).not.toContain(api.token);
  const stored = await page.evaluate((key) => sessionStorage.getItem(key), SESSION_KEY);
  expect(JSON.parse(stored ?? '{}')).toMatchObject({ token: api.token });
  const listCall = api.requests.find((r) => new URL(r.url()).pathname === '/api/admin/products');
  expect(listCall?.headers()['authorization']).toBe(`Bearer ${api.token}`);

  await page.reload();
  await expect(page.getByTestId('admin-product-row')).toHaveCount(50);

  const other = await context.newPage();
  await api.install(other);
  await other.goto('/admin');
  await expect(other.getByTestId('admin-login-form')).toBeVisible();
  await other.close();

  // The session reaches its expiry: the next action goes back to the login form.
  await page.evaluate((key) => {
    const session = JSON.parse(sessionStorage.getItem(key) ?? '{}') as Record<string, string>;
    sessionStorage.setItem(key, JSON.stringify({ ...session, expires_at: '2020-01-01T00:00:00Z' }));
  }, SESSION_KEY);
  await row(page, 'FM-0002').getByTestId('admin-price-save').click();
  await expect(page.getByTestId('admin-login-form')).toBeVisible();
  await expect(page.getByTestId('admin-message')).toHaveText(
    'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại',
  );
  expect(await page.evaluate((key) => sessionStorage.getItem(key), SESSION_KEY)).toBeNull();

  await logIn(page);
  await expect(page.getByTestId('admin-product-row')).toHaveCount(50);
  await page.getByTestId('admin-logout-button').click();
  await expect(page.getByTestId('admin-login-form')).toBeVisible();
  expect(await page.evaluate((key) => sessionStorage.getItem(key), SESSION_KEY)).toBeNull();
  for (const url of [...urls, page.url()]) expect(url).not.toContain(api.token);
});

test('a 401 from the api ends the session (BR-W63)', async ({ page }) => {
  const api = new FakeAdminApi();
  await api.install(page);
  await page.goto('/admin');
  await logIn(page);
  await expect(page.getByTestId('admin-product-row')).toHaveCount(50);
  // The token is refused from now on, for example after a JWT_SECRET change (BR-A13).
  await page.route('**/api/admin/products/**', (route) =>
    answer(route, 401, { error: 'unauthorized' }),
  );
  await row(page, 'FM-0003').getByTestId('admin-price-save').click();
  await expect(page.getByTestId('admin-login-form')).toBeVisible();
  await expect(page.getByTestId('admin-message')).toHaveText(
    'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại',
  );
});

test('too many logins says how long to wait (BR-W61)', async ({ page }) => {
  await page.route('**/api/admin/login', (route) =>
    answer(
      route,
      429,
      { error: 'rate_limited', limit: 'ip', retry_after_seconds: 42 },
      { 'retry-after': '42' },
    ),
  );
  await page.goto('/admin');
  await logIn(page);
  await expect(page.getByTestId('admin-message')).toHaveText(
    'Đăng nhập sai quá nhiều lần, thử lại sau 42 giây',
  );
  await expect(page.getByTestId('request-id')).toBeVisible();
});

test('changes the price and reloads the table (AC-S1-09-13)', async ({ page }) => {
  const api = new FakeAdminApi();
  await api.install(page);
  await page.goto('/admin');
  await logIn(page);
  const target = row(page, 'FM-0005');
  await target.getByTestId('admin-price-input').fill('650000');
  const patch = page.waitForRequest((r) => r.method() === 'PATCH');
  await target.getByTestId('admin-price-save').click();
  const sent = await patch;
  expect(sent.postDataJSON()).toEqual({ price_vnd: 650_000 });
  expect(sent.headers()['authorization']).toBe(`Bearer ${api.token}`);
  await expect(page.getByTestId('admin-message')).toHaveText('Đã lưu, đang xoá cache');
  await expect(target.getByTestId('admin-product-price')).toHaveText('650.000 ₫');

  api.cdn = 'enqueue_failed';
  await target.getByTestId('admin-price-input').fill('640000');
  await target.getByTestId('admin-price-save').click();
  await expect(page.getByTestId('admin-message')).toHaveText(
    'Đã lưu nhưng chưa xoá được cache, cần chạy invalidation tay theo runbook',
  );
  await target.getByTestId('admin-price-input').fill('0');
  await target.getByTestId('admin-price-save').click();
  await expect(page.getByTestId('admin-message')).toHaveText(
    'Giá phải là số nguyên từ 1 tới 20.000.000',
  );
});

test('changes stock and creates flash sales with every refusal shown (AC-S1-09-17)', async ({
  page,
}) => {
  const api = new FakeAdminApi();
  await api.install(page);
  await page.goto('/admin');
  await logIn(page);
  const x = row(page, 'FM-0010');

  await x.getByTestId('admin-stock-delta').fill('+5');
  await x.getByTestId('admin-stock-save').click();
  await expect(page.getByTestId('admin-message')).toHaveText('Đã lưu, đang xoá cache');
  await expect(x.getByTestId('admin-product-available')).toHaveText('15');
  await expect(x.getByTestId('admin-product-initial')).toHaveText('15');

  await x.getByTestId('admin-stock-delta').fill('-20');
  await x.getByTestId('admin-stock-save').click();
  await expect(page.getByTestId('admin-message')).toHaveText('Chỉ bớt được tối đa 15 cái');
  await expect(page.getByTestId('request-id')).toBeVisible();

  const productId = api.products[9]?.id ?? '';
  const createSale = async (id: string, price: string, from: number, to: number) => {
    await page.getByTestId('admin-sale-product').selectOption(id);
    await page.getByTestId('admin-sale-price').fill(price);
    await page.getByTestId('admin-sale-starts').fill(vietnamLocal(from));
    await page.getByTestId('admin-sale-ends').fill(vietnamLocal(to));
    await page.getByTestId('admin-sale-limit').fill('2');
    const post = page.waitForRequest(
      (r) => r.method() === 'POST' && r.url().endsWith('/flash-sales'),
    );
    await page.getByTestId('admin-sale-submit').click();
    return (await post).postDataJSON() as Record<string, unknown>;
  };

  const body = await createSale(productId, '490000', 10, 70);
  expect(body).toMatchObject({
    product_id: productId,
    sale_price_vnd: 490_000,
    per_order_limit: 2,
  });
  expect(String(body['starts_at'])).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+07:00$/);
  await expect(page.getByTestId('admin-message')).toHaveText('Đã tạo flash sale');
  await expect(x.getByTestId('admin-product-sales')).toContainText('490.000 ₫');

  await createSale(productId, '480000', 30, 90);
  await expect(page.getByTestId('admin-message')).toHaveText(
    'Trùng thời gian với một flash sale khác',
  );
  await expect(page.getByTestId('request-id')).toBeVisible();

  const other = api.products[11]?.id ?? '';
  await createSale(other, '590000', 10, 70);
  await expect(page.getByTestId('admin-message')).toHaveText(
    'Giá sale phải thấp hơn giá hiện tại 590.000 ₫',
  );
  await expect(page.getByTestId('request-id')).toBeVisible();
});
