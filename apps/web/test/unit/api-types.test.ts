import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  parseAdminProducts,
  parseOrder,
  parseProduct,
  parseProductList,
} from '../../src/lib/api-types.ts';
import { ORDER_MESSAGES, statusView } from '../../src/lib/order-status.ts';

const product = {
  id: 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c',
  sku: 'FM-0001',
  name: 'FlashMart Phone X',
  price_vnd: 9_990_000,
  image_path: '/images/products/fm-0001.svg',
  available: 100,
  flash_sale: null,
  updated_at: '2027-01-01T00:00:00Z',
};

describe('api response parsers', () => {
  it('accepts the shapes of api-openapi.yaml', () => {
    assert.deepEqual(parseProduct(product), product);
    assert.equal(parseProductList({ products: [product, product] })?.length, 2);
    const order = {
      order_id: product.id,
      status: 'paid',
      total_vnd: 4_990_000,
      created_at: '2027-01-01T00:00:00Z',
      expires_at: '2027-01-01T00:15:00Z',
      paid_at: '2027-01-01T00:01:00Z',
      closed_at: null,
      close_reason: null,
      items: [
        {
          product_id: product.id,
          sku: 'FM-0001',
          name: 'x',
          quantity: 1,
          unit_price_vnd: 4_990_000,
        },
      ],
    };
    assert.deepEqual(parseOrder(order), order);
    const admin = { ...product, initial: 100, flash_sales: [] };
    assert.equal(parseAdminProducts({ products: [admin] })?.length, 1);
  });

  it('refuses bodies the pages could not show', () => {
    assert.equal(parseProduct({ ...product, price_vnd: '9990000' }), undefined);
    assert.equal(parseProduct({ ...product, flash_sale: { id: 'x' } }), undefined);
    assert.equal(parseProductList({ products: [product, null] }), undefined);
    assert.equal(parseProductList([product]), undefined);
    assert.equal(parseOrder({ order_id: 'x', status: 'paid' }), undefined);
    assert.equal(parseAdminProducts({ products: [product] }), undefined);
  });
});

describe('statusView (BR-W41)', () => {
  it('polls only while the order waits for payment', () => {
    assert.equal(statusView('pending_payment').poll, true);
    for (const status of ['paid', 'expired', 'payment_failed', 'refunded']) {
      assert.equal(statusView(status).poll, false, status);
    }
  });

  it('has a Vietnamese title for every status and shows unknown ones raw', () => {
    assert.equal(statusView('pending_payment').title, 'Đang chờ thanh toán');
    assert.equal(statusView('paid').title, 'Đã thanh toán');
    assert.equal(statusView('expired').title, 'Đơn đã hết hạn');
    assert.equal(statusView('payment_failed').title, 'Thanh toán thất bại');
    assert.equal(statusView('refunded').title, 'Trạng thái: refunded');
    assert.equal(statusView('expired').productLink, true);
    assert.equal(ORDER_MESSAGES.notFound, 'Không tìm thấy đơn hàng');
  });
});
