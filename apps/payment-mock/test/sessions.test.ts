import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { escapeHtml, formatVnd, paymentPage } from '../src/page.ts';
import { SessionStore } from '../src/sessions.ts';

describe('SessionStore', () => {
  it('creates open sessions and finds them by id', () => {
    const store = new SessionStore();
    const session = store.create({ orderId: 'o1', amountVnd: 100, returnUrl: '/orders/o1' });
    assert.equal(session.status, 'open');
    assert.equal(store.get(session.id), session);
    assert.equal(store.get('nope'), undefined);
  });

  it('forgets sessions after the TTL, so memory does not grow forever', () => {
    let now = 0;
    const store = new SessionStore(1_000, () => now);
    const old = store.create({ orderId: 'o1', amountVnd: 1, returnUrl: '/' });
    now = 1_000;
    assert.equal(store.get(old.id), undefined, 'expired sessions are not served');
    store.create({ orderId: 'o2', amountVnd: 1, returnUrl: '/' });
    assert.equal(store.size, 1, 'creating a session sweeps expired ones');
  });
});

describe('payment page', () => {
  it('escapes every value it prints', () => {
    assert.equal(
      escapeHtml(`<a href="x">'&'</a>`),
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;',
    );
    const html = paymentPage({
      id: 's1',
      orderId: '<script>alert(1)</script>',
      amountVnd: 4_990_000,
      returnUrl: '/orders/1',
      status: 'open',
      createdAt: 0,
    });
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(html.includes('&lt;script&gt;'));
    assert.ok(html.includes('action="/pay/s1"'));
  });

  it('formats amounts in VND', () => {
    assert.equal(formatVnd(4_990_000), '4.990.000 ₫');
  });
});
