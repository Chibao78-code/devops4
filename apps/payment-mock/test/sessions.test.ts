import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  errorPage,
  escapeHtml,
  formatVietnamTime,
  formatVnd,
  paymentPage,
  SIMULATION_NOTICE,
} from '../src/page.ts';
import {
  SESSION_RETENTION_MS,
  SessionStore,
  SWEEP_INTERVAL_MS,
  type NewSession,
  type Session,
} from '../src/sessions.ts';
import { TXN_ID, UUID_V4 } from './helpers.ts';

const MINUTE = 60_000;

function store(start = 1_000_000) {
  const clock = { now: start };
  return { clock, sessions: new SessionStore({ now: () => clock.now }) };
}

function input(clockNow: number, overrides: Partial<NewSession> = {}): NewSession {
  return {
    orderId: 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c',
    amountVnd: 1_990_000,
    returnUrl: '/orders/b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c',
    expiresAt: clockNow + 15 * MINUTE,
    requestId: 'req-1',
    ...overrides,
  };
}

function opened(sessions: SessionStore, newSession: NewSession): Session {
  const result = sessions.open(newSession);
  assert.equal(result.kind, 'created');
  return result.session;
}

describe('SessionStore (spec section 3.2)', () => {
  it('creates an open session with a random UUID v4 and the request id (BR-P04, BR-P05)', () => {
    const { clock, sessions } = store();
    const session = opened(sessions, input(clock.now));
    assert.match(session.id, UUID_V4);
    assert.equal(session.status, 'open');
    assert.equal(session.requestId, 'req-1');
    assert.equal(session.createdAt, clock.now);
    assert.equal(sessions.get(session.id), session);
    assert.equal(sessions.get('3f1d2c4b-5a69-4e7f-8a1b-2c3d4e5f6a7b'), undefined);
  });

  it('reuses the open session of an order for the same amount, else conflicts (BR-P03)', () => {
    const { clock, sessions } = store();
    const session = opened(sessions, input(clock.now));
    assert.deepEqual(sessions.open(input(clock.now, { requestId: 'req-2' })), {
      kind: 'reused',
      session,
    });
    assert.equal(session.requestId, 'req-1', 'the first request id stays');
    assert.deepEqual(sessions.open(input(clock.now, { amountVnd: 1_000 })), { kind: 'conflict' });
    assert.equal(sessions.size, 1);
  });

  it('conflicts once the session of the order is completed or expired (BR-P03, A-04)', () => {
    const completed = store();
    const paid = opened(completed.sessions, input(completed.clock.now));
    completed.sessions.complete(paid, 'failed');
    assert.equal(completed.sessions.open(input(completed.clock.now)).kind, 'conflict');

    const expired = store();
    opened(expired.sessions, input(expired.clock.now));
    expired.clock.now += 15 * MINUTE;
    assert.equal(expired.sessions.open(input(expired.clock.now)).kind, 'conflict');
  });

  it('derives expired when read at or after expires_at (spec section 3.2)', () => {
    const { clock, sessions } = store();
    const session = opened(sessions, input(clock.now));
    clock.now = session.expiresAt - 1;
    assert.equal(sessions.state(session), 'open');
    clock.now = session.expiresAt;
    assert.equal(sessions.state(session), 'expired');
    assert.equal(session.status, 'open', 'expiry is derived, not stored');
  });

  it('completes once with txn_ + 32 hex and completed_at = now (BR-P06)', () => {
    const { clock, sessions } = store();
    const session = opened(sessions, input(clock.now));
    clock.now += 1_234;
    const result = sessions.complete(session, 'succeeded');
    assert.equal(result.kind, 'completed');
    assert.ok(result.kind === 'completed');
    assert.match(result.providerTxnId, TXN_ID);
    assert.equal(result.completedAt, clock.now);
    assert.equal(session.status, 'succeeded');
    assert.equal(session.providerTxnId, result.providerTxnId);
    assert.equal(sessions.complete(session, 'failed').kind, 'already_completed');
    assert.equal(session.status, 'succeeded', 'a final state never changes');

    const other = opened(sessions, input(clock.now, { orderId: 'another-order' }));
    assert.notEqual(
      (sessions.complete(other, 'succeeded') as { providerTxnId: string }).providerTxnId,
      result.providerTxnId,
    );
  });

  it('refuses to complete an expired session, also later (BR-P06)', () => {
    const { clock, sessions } = store();
    const session = opened(sessions, input(clock.now));
    clock.now = session.expiresAt;
    assert.equal(sessions.complete(session, 'succeeded').kind, 'expired');
    assert.equal(session.providerTxnId, undefined);
  });
});

describe('SessionStore memory (BR-P08)', () => {
  it('forgets an unpaid session 1 hour after expires_at', () => {
    const { clock, sessions } = store();
    const session = opened(sessions, input(clock.now));
    clock.now = session.expiresAt + SESSION_RETENTION_MS - 1;
    sessions.sweep();
    assert.equal(sessions.get(session.id), session);
    clock.now += 1;
    sessions.sweep();
    assert.equal(sessions.get(session.id), undefined);
    assert.equal(sessions.open(input(clock.now)).kind, 'created', 'the order index is cleared too');
  });

  it('keeps a completed session while its callback runs, then 1 hour after the later end', () => {
    const { clock, sessions } = store();
    const session = opened(sessions, input(clock.now));
    sessions.complete(session, 'succeeded');
    sessions.callbackScheduled(session);
    clock.now = session.expiresAt + 2 * SESSION_RETENTION_MS;
    sessions.sweep();
    assert.equal(sessions.get(session.id), session, 'callback still being delivered');

    sessions.callbackEnded(session, 'delivered');
    assert.equal(session.callback, 'delivered');
    clock.now += SESSION_RETENTION_MS - 1;
    sessions.sweep();
    assert.equal(sessions.get(session.id), session);
    clock.now += 1;
    sessions.sweep();
    assert.equal(sessions.get(session.id), undefined);
  });

  it('counts from expires_at when the callback ended before it', () => {
    const { clock, sessions } = store();
    const session = opened(sessions, input(clock.now));
    sessions.complete(session, 'succeeded');
    sessions.callbackEnded(session, 'dropped');
    clock.now = session.expiresAt + SESSION_RETENTION_MS - 1;
    sessions.sweep();
    assert.equal(sessions.get(session.id), session);
  });

  it('sweeps by itself when a session is created, at most once a minute', () => {
    const clock = { now: 1_000_000 };
    const sessions = new SessionStore({ now: () => clock.now, retentionMs: 1_000 });
    const old = opened(sessions, input(clock.now, { orderId: 'old', expiresAt: clock.now + 1 }));
    clock.now += 2_000;
    opened(sessions, input(clock.now, { orderId: 'new' }));
    assert.equal(sessions.get(old.id), old, 'the last sweep was less than a minute ago');
    clock.now += SWEEP_INTERVAL_MS;
    opened(sessions, input(clock.now, { orderId: 'newer' }));
    assert.equal(sessions.get(old.id), undefined);
    assert.equal(sessions.size, 2);
  });
});

function sessionFixture(overrides: Partial<Session> = {}): Session {
  return {
    id: '3f1d2c4b-5a69-4e7f-8a1b-2c3d4e5f6a7b',
    orderId: 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c',
    amountVnd: 1_990_000,
    returnUrl: '/orders/b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c',
    expiresAt: Date.parse('2027-01-05T09:45:00.000Z'),
    createdAt: Date.parse('2027-01-05T09:30:00.120Z'),
    requestId: 'req-1',
    status: 'open',
    callback: 'none',
    ...overrides,
  };
}

describe('payment page (spec section 3.4, BR-P09)', () => {
  it('formats amounts in VND and times in Vietnam', () => {
    assert.equal(formatVnd(1_990_000), '1.990.000 ₫');
    assert.equal(formatVietnamTime(Date.parse('2027-01-05T09:45:00Z')), '16:45:00 05/01/2027');
  });

  it('shows the notice, the order, the amount, the deadline and two buttons', () => {
    const html = paymentPage(sessionFixture());
    assert.ok(html.includes(escapeHtml(SIMULATION_NOTICE)));
    assert.ok(html.includes('b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c'));
    assert.ok(html.includes('1.990.000 ₫'));
    assert.ok(html.includes('16:45:00 05/01/2027'));
    assert.ok(
      html.includes('<form method="post" action="/pay/3f1d2c4b-5a69-4e7f-8a1b-2c3d4e5f6a7b">'),
    );
    assert.ok(html.includes('name="status" value="succeeded">Thanh toán thành công</button>'));
    assert.ok(html.includes('name="status" value="failed">Thanh toán thất bại</button>'));
    assert.ok(!html.includes('<script'), 'no JavaScript');
  });

  it('escapes every value it prints', () => {
    assert.equal(
      escapeHtml(`<a href="x">'&'</a>`),
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;',
    );
    const evil = sessionFixture({
      orderId: '<script>alert(1)</script>',
      returnUrl: '/orders/"><script>alert(2)</script>',
    });
    for (const html of [
      paymentPage(evil),
      errorPage('already_completed', '<img src=x onerror=alert(3)>', evil),
    ]) {
      assert.ok(!html.includes('<script>alert'), html);
      assert.ok(!html.includes('<img src=x'), html);
    }
  });

  it('error pages show the request id and link back to return_url when the session is known', () => {
    const known = errorPage('expired', 'req-err-1', sessionFixture());
    assert.ok(known.includes('<code>req-err-1</code>'));
    assert.ok(known.includes('href="/orders/b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c"'));
    const unknown = errorPage('not_found', 'req-err-2', undefined);
    assert.ok(unknown.includes('<code>req-err-2</code>'));
    assert.ok(!unknown.includes('href='));
  });
});
