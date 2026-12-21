'use client';

// Product table, price and stock changes, new flash sales (docs/specs/S1-09-web.md BR-W64 to BR-W66).
// The table is loaded from GET /api/admin/products and loaded again after every successful change.
import { useCallback, useEffect, useState } from 'react';
import {
  flashSaleNotice,
  flashSaleRequest,
  parsePrice,
  parseStockDelta,
  productUpdateNotice,
  type AdminNotice,
  type FlashSaleForm,
} from '../../lib/admin.ts';
import { parseAdminProducts, type AdminProduct } from '../../lib/api-types.ts';
import { formatVietnamTime, formatVnd } from '../../lib/format.ts';
import type { AdminCall } from './admin-app.tsx';
import { AdminNoticeView } from './admin-notice.tsx';

type Table =
  | { kind: 'loading' }
  | { kind: 'failed'; requestId: string }
  | { kind: 'ready'; products: AdminProduct[] };

export function AdminDashboard({
  adminCall,
  onLogout,
}: {
  adminCall: AdminCall;
  onLogout: () => void;
}) {
  const [table, setTable] = useState<Table>({ kind: 'loading' });
  const [notice, setNotice] = useState<AdminNotice | undefined>();

  const loadProducts = useCallback(
    async (isCurrent: () => boolean = () => true) => {
      const result = await adminCall({ path: '/api/admin/products' });
      if (result === undefined || !isCurrent()) return;
      const products =
        result.kind === 'response' && result.status === 200
          ? parseAdminProducts(result.body)
          : undefined;
      setTable(
        products === undefined
          ? { kind: 'failed', requestId: result.requestId }
          : { kind: 'ready', products },
      );
    },
    [adminCall],
  );

  useEffect(() => {
    let current = true;
    void loadProducts(() => current);
    return () => {
      current = false;
    };
  }, [loadProducts]);

  const updateProduct = async (
    id: string,
    body: { price_vnd: number } | { stock_delta: number },
  ) => {
    const result = await adminCall({
      method: 'PATCH',
      path: `/api/admin/products/${encodeURIComponent(id)}`,
      body,
    });
    if (result === undefined) return false;
    setNotice(productUpdateNotice(result));
    const ok = result.kind === 'response' && result.status === 200;
    if (ok) await loadProducts();
    return ok;
  };

  const createFlashSale = async (form: FlashSaleForm) => {
    const parsed = flashSaleRequest(form, Date.now());
    if (!parsed.ok) {
      setNotice({ tone: 'error', text: parsed.message });
      return false;
    }
    const result = await adminCall({
      method: 'POST',
      path: '/api/admin/flash-sales',
      body: parsed.value,
    });
    if (result === undefined) return false;
    setNotice(flashSaleNotice(result));
    const ok = result.kind === 'response' && result.status === 201;
    if (ok) await loadProducts();
    return ok;
  };

  return (
    <>
      <div className="form-row">
        <span className="muted">Đã đăng nhập.</span>
        <button
          type="button"
          className="secondary"
          data-testid="admin-logout-button"
          onClick={onLogout}
        >
          Đăng xuất
        </button>
      </div>
      <AdminNoticeView notice={notice} />
      {table.kind === 'loading' && <p className="muted">Đang tải sản phẩm…</p>}
      {table.kind === 'failed' && (
        <AdminNoticeView
          notice={{
            tone: 'error',
            text: 'Chưa tải được danh sách sản phẩm.',
            requestId: table.requestId,
          }}
        />
      )}
      {table.kind === 'ready' && (
        <>
          <FlashSaleCreator products={table.products} onCreate={createFlashSale} />
          <section className="admin-section">
            <h2>Sản phẩm</h2>
            <table className="admin-table">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Tên</th>
                  <th>Giá</th>
                  <th>Ban đầu</th>
                  <th>Còn</th>
                  <th>Flash sale chưa kết thúc</th>
                  <th>Đổi giá</th>
                  <th>Đổi tồn kho (+/-)</th>
                </tr>
              </thead>
              <tbody>
                {table.products.map((product) => (
                  <ProductRow
                    key={product.id}
                    product={product}
                    onUpdate={updateProduct}
                    onInvalid={(text) => setNotice({ tone: 'error', text })}
                  />
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </>
  );
}

function ProductRow({
  product,
  onUpdate,
  onInvalid,
}: {
  product: AdminProduct;
  onUpdate: (id: string, body: { price_vnd: number } | { stock_delta: number }) => Promise<boolean>;
  onInvalid: (message: string) => void;
}) {
  const [price, setPrice] = useState(String(product.price_vnd));
  const [delta, setDelta] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (body: { price_vnd: number } | { stock_delta: number }, reset: () => void) => {
    setBusy(true);
    if (await onUpdate(product.id, body)) reset();
    setBusy(false);
  };

  return (
    <tr data-testid="admin-product-row" data-sku={product.sku}>
      <td>{product.sku}</td>
      <td>{product.name}</td>
      <td data-testid="admin-product-price">{formatVnd(product.price_vnd)}</td>
      <td data-testid="admin-product-initial">{product.initial}</td>
      <td data-testid="admin-product-available">{product.available}</td>
      <td data-testid="admin-product-sales">
        {product.flash_sales.length === 0
          ? '-'
          : product.flash_sales.map((sale) => (
              <div key={sale.id}>
                {formatVnd(sale.sale_price_vnd)}, {formatVietnamTime(sale.starts_at)} →{' '}
                {formatVietnamTime(sale.ends_at)}, tối đa {sale.per_order_limit}
              </div>
            ))}
      </td>
      <td>
        <input
          data-testid="admin-price-input"
          inputMode="numeric"
          aria-label={`Giá mới của ${product.sku}`}
          value={price}
          onChange={(event) => setPrice(event.target.value)}
        />{' '}
        <button
          type="button"
          data-testid="admin-price-save"
          disabled={busy}
          onClick={() => {
            const parsed = parsePrice(price);
            if (!parsed.ok) onInvalid(parsed.message);
            else void run({ price_vnd: parsed.value }, () => undefined);
          }}
        >
          Lưu giá
        </button>
      </td>
      <td>
        <input
          data-testid="admin-stock-delta"
          inputMode="numeric"
          aria-label={`Thay đổi tồn kho của ${product.sku}`}
          placeholder="+5 hoặc -5"
          value={delta}
          onChange={(event) => setDelta(event.target.value)}
        />{' '}
        <button
          type="button"
          data-testid="admin-stock-save"
          disabled={busy}
          onClick={() => {
            const parsed = parseStockDelta(delta.replace(/^\+/, ''));
            if (!parsed.ok) onInvalid(parsed.message);
            else void run({ stock_delta: parsed.value }, () => setDelta(''));
          }}
        >
          Lưu tồn kho
        </button>
      </td>
    </tr>
  );
}

function FlashSaleCreator({
  products,
  onCreate,
}: {
  products: AdminProduct[];
  onCreate: (form: FlashSaleForm) => Promise<boolean>;
}) {
  const empty: FlashSaleForm = {
    productId: '',
    salePrice: '',
    startsAt: '',
    endsAt: '',
    perOrderLimit: '2',
  };
  const [form, setForm] = useState<FlashSaleForm>(empty);
  const [busy, setBusy] = useState(false);
  const set = (field: keyof FlashSaleForm) => (value: string) =>
    setForm((f) => ({ ...f, [field]: value }));

  return (
    <section className="admin-section">
      <h2>Tạo flash sale</h2>
      <p className="muted">Giờ theo giờ Việt Nam (UTC+07:00).</p>
      <div className="form-row">
        <select
          data-testid="admin-sale-product"
          aria-label="Sản phẩm"
          value={form.productId}
          onChange={(event) => set('productId')(event.target.value)}
        >
          <option value="">Chọn sản phẩm</option>
          {products.map((product) => (
            <option key={product.id} value={product.id}>
              {product.sku} {product.name}
            </option>
          ))}
        </select>
        <label>
          Giá sale{' '}
          <input
            data-testid="admin-sale-price"
            inputMode="numeric"
            value={form.salePrice}
            onChange={(event) => set('salePrice')(event.target.value)}
          />
        </label>
        <label>
          Bắt đầu{' '}
          <input
            data-testid="admin-sale-starts"
            type="datetime-local"
            value={form.startsAt}
            onChange={(event) => set('startsAt')(event.target.value)}
          />
        </label>
        <label>
          Kết thúc{' '}
          <input
            data-testid="admin-sale-ends"
            type="datetime-local"
            value={form.endsAt}
            onChange={(event) => set('endsAt')(event.target.value)}
          />
        </label>
        <label>
          Tối đa mỗi đơn{' '}
          <input
            data-testid="admin-sale-limit"
            type="number"
            min={1}
            max={10}
            value={form.perOrderLimit}
            onChange={(event) => set('perOrderLimit')(event.target.value)}
          />
        </label>
        <button
          type="button"
          data-testid="admin-sale-submit"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onCreate(form).then((created) => {
              if (created) setForm(empty);
              setBusy(false);
            });
          }}
        >
          Tạo flash sale
        </button>
      </div>
    </section>
  );
}
