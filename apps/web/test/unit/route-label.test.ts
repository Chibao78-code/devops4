import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { routeTemplate, UNMATCHED_ROUTE } from '../../src/lib/route-label.ts';

describe('routeTemplate (spec section 3.3)', () => {
  it('maps every path of the table to its template', () => {
    const id = 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c';
    const cases: [string, string][] = [
      ['/', '/'],
      [`/products/${id}`, '/products/:id'],
      ['/products/khong-phai-uuid', '/products/:id'],
      [`/checkout?product_id=${id}&quantity=1`, '/checkout'],
      [`/orders/${id}`, '/orders/:id'],
      ['/admin', '/admin'],
      ['/internal/revalidate', '/internal/revalidate'],
      ['/_next/static/chunks/3oc7pworxgwzs.js', '/_next/static/*'],
      ['/images/products/fm-0001.svg', '/images/*'],
      ['/favicon.ico', '/favicon.ico'],
    ];
    for (const [path, label] of cases) assert.equal(routeTemplate(path), label, path);
  });

  it('counts client-side navigation requests (?_rsc=) as the page they load', () => {
    assert.equal(routeTemplate('/products/abc?_rsc=1x2y3'), '/products/:id');
    assert.equal(routeTemplate('/?_rsc=1x2y3'), '/');
  });

  it('labels everything else unmatched, so no real path becomes a label value', () => {
    for (const path of [
      '/products/a/b',
      '/wp-login.php',
      '/internal/chaos',
      '/metrics',
      '/api/x',
      undefined,
    ]) {
      assert.equal(routeTemplate(path), path === undefined ? '/' : UNMATCHED_ROUTE, String(path));
    }
  });

  it('ignores a trailing slash and a fragment', () => {
    assert.equal(routeTemplate('/admin/'), '/admin');
    assert.equal(routeTemplate('/checkout#top'), '/checkout');
  });
});
