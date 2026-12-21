import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isPayUrl, isUuid } from '../../src/lib/ids.ts';
import { PLACEHOLDER_IMAGE, safeImagePath } from '../../src/lib/images.ts';
import { checkoutHref, orderHref, productHref } from '../../src/lib/links.ts';

describe('isUuid', () => {
  it('accepts only lowercase UUIDs, the form the api returns', () => {
    assert.equal(isUuid('b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c'), true);
    assert.equal(isUuid('B7E0C3D2-1A4F-4E8B-9C21-5D6E7F8A9B0C'), false);
    assert.equal(isUuid('khong-phai-uuid'), false);
    assert.equal(isUuid('b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c/x'), false);
    assert.equal(isUuid(undefined), false);
  });
});

describe('isPayUrl (spec section 5, case 9)', () => {
  it('accepts /pay/<session id> on this origin only', () => {
    assert.equal(isPayUrl('/pay/3f1d2c4b-5a69-4e7f-8a1b-2c3d4e5f6a7b'), true);
    assert.equal(isPayUrl('https://evil.example/pay/3f1d2c4b-5a69-4e7f-8a1b-2c3d4e5f6a7b'), false);
    assert.equal(isPayUrl('//evil.example/pay/3f1d2c4b-5a69-4e7f-8a1b-2c3d4e5f6a7b'), false);
    assert.equal(isPayUrl('/pay/3f1d2c4b'), false);
    assert.equal(isPayUrl('javascript:alert(1)'), false);
    assert.equal(isPayUrl(42), false);
  });
});

describe('links', () => {
  it('builds same-origin page links', () => {
    const id = 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c';
    assert.equal(productHref(id), `/products/${id}`);
    assert.equal(orderHref(id), `/orders/${id}`);
    assert.equal(checkoutHref(id, 2), `/checkout?product_id=${id}&quantity=2`);
  });
});

describe('safeImagePath', () => {
  it('keeps our image paths and replaces anything else', () => {
    assert.equal(safeImagePath('/images/products/fm-0001.svg'), '/images/products/fm-0001.svg');
    assert.equal(safeImagePath('https://evil.example/x.svg'), PLACEHOLDER_IMAGE);
    assert.equal(safeImagePath('javascript:alert(1)'), PLACEHOLDER_IMAGE);
    assert.equal(safeImagePath('/images/../secret.svg'), PLACEHOLDER_IMAGE);
  });
});
