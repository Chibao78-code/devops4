import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { formatVietnamTime } from '../src/page.ts';
import {
  CALLBACK_FIELDS,
  completeSession,
  createSession,
  expectedSignature,
  memoryLogger,
  newSession,
  seriesValue,
  sessionRequest,
  startFakeApi,
  startMock,
  submitForm,
  TXN_ID,
  UUID_V4,
  type FakeApi,
  type MemoryLogger,
  type RunningMock,
} from './helpers.ts';

const MINUTE = 60_000;
const SESSION_FIELDS = [
  'amount_vnd',
  'created_at',
  'expires_at',
  'order_id',
  'pay_url',
  'session_id',
  'status',
];

let fakeApi: FakeApi;
let mock: RunningMock;
let log: MemoryLogger;
/** Added to payment-mock's clock: moves sessions past expires_at without waiting. */
let clockOffsetMs = 0;

before(async () => {
  fakeApi = await startFakeApi();
  log = memoryLogger();
  mock = await startMock({
    logger: log.logger,
    callbackUrl: fakeApi.url,
    now: () => Date.now() + clockOffsetMs,
  });
});
after(async () => {
  await mock.close();
  await fakeApi.close();
});
beforeEach(() => {
  clockOffsetMs = 0;
  fakeApi.reset();
});

const eventFor = (event: string, sessionId: string) =>
  log.events(event).filter((line) => line['session_id'] === sessionId);

async function errorCode(res: Response): Promise<string> {
  return ((await res.json()) as { error: string }).error;
}

/** A session past its expires_at: created normally, then the clock moves 16 minutes ahead. */
async function expiredSession(headers: Record<string, string> = {}) {
  const session = await newSession(mock.url, sessionRequest(), headers);
  clockOffsetMs = 16 * MINUTE;
  return session;
}

describe('POST /sessions (AC-S1-05-01 to AC-S1-05-03)', () => {
  it('creates an open session matching the Session schema and logs the request id', async () => {
    const body = sessionRequest();
    const res = await createSession(mock.url, body, { 'x-request-id': 'req-create-1' });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    const session = (await res.json()) as Record<string, unknown>;
    assert.deepEqual(Object.keys(session).sort(), SESSION_FIELDS);
    assert.match(String(session['session_id']), UUID_V4);
    assert.equal(session['order_id'], body['order_id']);
    assert.equal(session['amount_vnd'], 1_990_000);
    assert.equal(session['status'], 'open');
    assert.equal(session['pay_url'], `/pay/${String(session['session_id'])}`);
    assert.equal(session['expires_at'], body['expires_at']);
    assert.ok(Math.abs(Date.parse(String(session['created_at'])) - Date.now()) < 5_000);

    const [created] = eventFor('payment.session.created', String(session['session_id']));
    assert.equal(created?.['msg'], 'payment.session.created');
    assert.equal(created?.['level'], 'info');
    assert.equal(created?.['request_id'], 'req-create-1');
    assert.equal(created?.['reused'], false);
    assert.equal(created?.['order_id'], body['order_id']);
    assert.equal(created?.['amount_vnd'], 1_990_000);
    assert.equal(created?.['expires_at'], body['expires_at']);
  });

  it('returns the open session with 200 for the same amount, 409 for another (AC-S1-05-02)', async () => {
    const body = sessionRequest();
    const first = await newSession(mock.url, body);
    const again = await createSession(mock.url, body);
    assert.equal(again.status, 200);
    assert.deepEqual(await again.json(), first);
    assert.deepEqual(
      eventFor('payment.session.created', first.session_id).map((l) => l['reused']),
      [false, true],
    );
    const other = await createSession(mock.url, { ...body, amount_vnd: 1_000 });
    assert.equal(other.status, 409);
    assert.equal(await errorCode(other), 'session_conflict');
  });

  it('answers 409 session_conflict when the session of the order is completed or expired', async () => {
    const paid = sessionRequest();
    const session = await newSession(mock.url, paid);
    assert.equal((await completeSession(mock.url, session.session_id)).status, 200);
    const afterPaid = await createSession(mock.url, paid);
    assert.equal(afterPaid.status, 409);
    assert.equal(await errorCode(afterPaid), 'session_conflict');

    const late = sessionRequest();
    await newSession(mock.url, late);
    clockOffsetMs = 16 * MINUTE;
    const renewed = {
      ...late,
      expires_at: new Date(Date.now() + clockOffsetMs + 10 * MINUTE).toISOString(),
    };
    assert.equal((await createSession(mock.url, renewed)).status, 409);
    await mock.callbacks.idle();
  });

  it('rejects invalid bodies with 400 validation_failed and creates nothing (AC-S1-05-03)', async () => {
    const valid = sessionRequest();
    const withoutOrder: Record<string, unknown> = { ...valid };
    delete withoutOrder['order_id'];
    const cases: [string, unknown][] = [
      ['amount_vnd', { ...valid, amount_vnd: 0 }],
      ['amount_vnd', { ...valid, amount_vnd: 2_147_483_648 }],
      ['amount_vnd', { ...valid, amount_vnd: 1.5 }],
      ['return_url', { ...valid, return_url: 'https://evil.example/x' }],
      ['return_url', { ...valid, return_url: '//evil.example' }],
      ['return_url', { ...valid, return_url: '/\\evil.example' }],
      ['return_url', { ...valid, return_url: `/${'a'.repeat(512)}` }],
      ['expires_at', { ...valid, expires_at: new Date(Date.now() - 1_000).toISOString() }],
      ['expires_at', { ...valid, expires_at: new Date(Date.now() + 61 * MINUTE).toISOString() }],
      ['expires_at', { ...valid, expires_at: 'tomorrow' }],
      ['order_id', withoutOrder],
      ['order_id', { ...valid, order_id: 'not-a-uuid' }],
      ['(body)', '{"order_id":'],
    ];
    const before = mock.sessions.size;
    for (const [field, body] of cases) {
      const res = await createSession(mock.url, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      const error = (await res.json()) as { error: string; problems: string[] };
      assert.equal(error.error, 'validation_failed');
      assert.ok(
        error.problems.some((problem) => problem.startsWith(`${field}:`)),
        `${field}: ${JSON.stringify(error.problems)}`,
      );
    }
    assert.equal(mock.sessions.size, before, 'no session was created');
  });

  it('accepts the limits themselves: 2147483647 VND and a 512-character return_url', async () => {
    const res = await createSession(
      mock.url,
      sessionRequest({ amount_vnd: 2_147_483_647, return_url: `/${'a'.repeat(511)}` }),
    );
    assert.equal(res.status, 201);
  });
});

describe('GET /pay/:session_id (AC-S1-05-04)', () => {
  it('shows the payment page of an open session, never cached', async () => {
    const body = sessionRequest();
    const session = await newSession(mock.url, body);
    const res = await fetch(`${mock.url}${session.pay_url}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /^text\/html/);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    const html = await res.text();
    assert.ok(html.includes('FlashMart Pay (giả lập, không trừ tiền thật)'));
    assert.ok(html.includes(String(body['order_id'])));
    assert.ok(html.includes('1.990.000 ₫'));
    assert.ok(html.includes(formatVietnamTime(Date.parse(String(body['expires_at'])))));
    assert.ok(html.includes('value="succeeded"'));
    assert.ok(html.includes('value="failed"'));
  });

  it('answers 409, 410 and 404 HTML pages that show the x-request-id', async () => {
    const completed = await newSession(mock.url);
    await completeSession(mock.url, completed.session_id);
    const expired = await expiredSession();
    const checks: [string, number, boolean][] = [
      [completed.session_id, 409, true],
      [expired.session_id, 410, true],
      [randomUUID(), 404, false],
    ];
    for (const [sessionId, status, linksBack] of checks) {
      const requestId = `req-page-${status}`;
      const res = await fetch(`${mock.url}/pay/${sessionId}`, {
        headers: { 'x-request-id': requestId },
      });
      assert.equal(res.status, status);
      assert.match(res.headers.get('content-type') ?? '', /^text\/html/);
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
      const html = await res.text();
      assert.ok(html.includes(`<code>${requestId}</code>`), `${status} shows the request id`);
      assert.equal(html.includes('href="/orders/'), linksBack, `${status} links to return_url`);
    }
    await mock.callbacks.idle();
  });
});

describe('POST /pay/:session_id, the form (AC-S1-05-05)', () => {
  it('redirects to return_url with 303 and answers a 409 page the second time', async () => {
    const body = sessionRequest();
    const session = await newSession(mock.url, body);
    const res = await submitForm(mock.url, session.session_id, 'status=succeeded');
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), body['return_url']);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');

    const again = await submitForm(mock.url, session.session_id, 'status=succeeded', {
      'x-request-id': 'req-form-again',
    });
    assert.equal(again.status, 409);
    assert.match(again.headers.get('content-type') ?? '', /^text\/html/);
    assert.ok((await again.text()).includes('req-form-again'));
    await mock.callbacks.idle();
    assert.equal(fakeApi.received.length, 1, 'one callback for one payment');
  });

  it('sends the declined payment as status failed', async () => {
    const session = await newSession(mock.url);
    assert.equal((await submitForm(mock.url, session.session_id, 'status=failed')).status, 303);
    await mock.callbacks.idle();
    const callback = fakeApi.received.at(-1);
    assert.equal((JSON.parse(callback?.body ?? '{}') as { status: string }).status, 'failed');
  });

  it('answers a 400 HTML page for a missing or unknown status, and 410, 404 pages', async () => {
    const session = await newSession(mock.url);
    for (const form of ['', 'status=paid', 'outcome=success']) {
      const res = await submitForm(mock.url, session.session_id, form);
      assert.equal(res.status, 400, form);
      assert.match(res.headers.get('content-type') ?? '', /^text\/html/);
    }
    assert.equal(mock.sessions.state(mock.sessions.get(session.session_id)!), 'open');
    const expired = await expiredSession();
    assert.equal((await submitForm(mock.url, expired.session_id, 'status=succeeded')).status, 410);
    assert.equal((await submitForm(mock.url, randomUUID(), 'status=succeeded')).status, 404);
    assert.equal(fakeApi.received.length, 0);
  });
});

describe('POST /pay/:session_id/complete (AC-S1-05-06, AC-S1-05-07)', () => {
  it('answers at once, then sends exactly one signed callback after the delay', async () => {
    const delayed = await startMock({
      logger: log.logger,
      callbackUrl: fakeApi.url,
      callbackDelayMs: 300,
    });
    try {
      const body = sessionRequest();
      const session = await newSession(delayed.url, body, { 'x-request-id': 'req-order-R' });
      const started = Date.now();
      const res = await completeSession(delayed.url, session.session_id);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
      assert.equal(fakeApi.received.length, 0, 'the response does not wait for the callback');
      const completed = (await res.json()) as Record<string, unknown>;
      assert.deepEqual(Object.keys(completed).sort(), [
        'completed_at',
        'order_id',
        'provider_txn_id',
        'session_id',
        'status',
      ]);
      assert.equal(completed['session_id'], session.session_id);
      assert.equal(completed['order_id'], body['order_id']);
      assert.equal(completed['status'], 'succeeded');
      assert.match(String(completed['provider_txn_id']), TXN_ID);
      assert.match(String(completed['completed_at']), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);

      await delayed.callbacks.idle();
      assert.equal(fakeApi.received.length, 1);
      const [callback] = fakeApi.received;
      assert.ok(callback);
      assert.ok(callback.at - started >= 290, `callback after ${callback.at - started} ms`);
      const payload = JSON.parse(callback.body) as Record<string, unknown>;
      assert.deepEqual(Object.keys(payload), CALLBACK_FIELDS);
      assert.deepEqual(payload, {
        provider_txn_id: completed['provider_txn_id'],
        session_id: session.session_id,
        order_id: body['order_id'],
        status: 'succeeded',
        amount_vnd: 1_990_000,
        completed_at: completed['completed_at'],
      });
      assert.ok(Math.abs(Number(callback.timestamp) - Date.now() / 1000) <= 5);
      assert.equal(callback.signature, expectedSignature(callback.timestamp ?? '', callback.body));
      assert.equal(callback.attempt, '1');
      assert.equal(callback.requestId, 'req-order-R');

      const [delivered] = eventFor('payment.callback.delivered', session.session_id);
      assert.equal(delivered?.['request_id'], 'req-order-R');
      assert.equal(delivered?.['provider_txn_id'], completed['provider_txn_id']);
      const [done] = eventFor('payment.session.completed', session.session_id);
      assert.equal(done?.['callback'], 'scheduled');
      assert.equal(done?.['status'], 'succeeded');
      assert.equal(done?.['order_id'], body['order_id']);
      assert.equal(done?.['provider_txn_id'], completed['provider_txn_id']);
    } finally {
      await delayed.close();
    }
  });

  it('answers 409 when completed, 410 when expired, 404 when unknown (AC-S1-05-07)', async () => {
    const completed = await newSession(mock.url);
    assert.equal((await completeSession(mock.url, completed.session_id)).status, 200);
    await mock.callbacks.idle();
    const expired = await expiredSession();

    const twice = await completeSession(mock.url, completed.session_id, { status: 'failed' });
    assert.equal(twice.status, 409);
    assert.equal(await errorCode(twice), 'session_already_completed');
    const late = await completeSession(mock.url, expired.session_id);
    assert.equal(late.status, 410);
    assert.equal(await errorCode(late), 'session_expired');
    const unknown = await completeSession(mock.url, randomUUID());
    assert.equal(unknown.status, 404);
    assert.equal(await errorCode(unknown), 'session_not_found');
    await mock.callbacks.idle();
    assert.equal(fakeApi.received.length, 1, 'only the first completion sent a callback');
  });

  it('answers 400 validation_failed for a bad status and keeps the session open', async () => {
    const session = await newSession(mock.url);
    for (const body of [{}, { status: 'paid' }, { outcome: 'success' }]) {
      const res = await completeSession(mock.url, session.session_id, body);
      assert.equal(res.status, 400);
      const error = (await res.json()) as { error: string; problems: string[] };
      assert.equal(error.error, 'validation_failed');
      assert.ok(error.problems.length > 0);
    }
    assert.equal(mock.sessions.state(mock.sessions.get(session.session_id)!), 'open');
  });

  it('counts completed sessions by status for the SLI denominator (TL decision D3)', async () => {
    const count = async (status: string) =>
      (await seriesValue(mock.metrics, 'flashmart_payment_sessions_completed_total', {
        status,
      })) ?? -1;
    const succeeded = await count('succeeded');
    const failed = await count('failed');
    assert.ok(succeeded >= 0 && failed >= 0, 'both series exist before any payment');
    await completeSession(mock.url, (await newSession(mock.url)).session_id);
    await completeSession(mock.url, (await newSession(mock.url)).session_id, { status: 'failed' });
    const expired = await expiredSession();
    await completeSession(mock.url, expired.session_id);
    assert.equal(await count('succeeded'), succeeded + 1);
    assert.equal(await count('failed'), failed + 1);
    await mock.callbacks.idle();
  });
});

describe('route labels and chaos scope (spec sections 3.3, 3.7, BR-P51)', () => {
  it('labels requests with the route templates of the spec', async () => {
    const session = await newSession(mock.url);
    await fetch(`${mock.url}/pay/${session.session_id}`);
    await completeSession(mock.url, session.session_id);
    await mock.callbacks.idle();
    const requests = (route: string, method: string) =>
      seriesValue(mock.metrics, 'http_server_request_duration_seconds_count', { route, method });
    assert.ok(((await requests('/sessions', 'POST')) ?? 0) > 0);
    assert.ok(((await requests('/pay/:session_id', 'GET')) ?? 0) > 0);
    assert.ok(((await requests('/pay/:session_id/complete', 'POST')) ?? 0) > 0);
  });

  it('payment_latency_ms does not slow down the payment page or the complete endpoint', async () => {
    const session = await newSession(mock.url);
    assert.equal(mock.chaos.update({ payment_latency_ms: 1_000 }).ok, true);
    try {
      const started = Date.now();
      assert.equal((await fetch(`${mock.url}/pay/${session.session_id}`)).status, 200);
      assert.equal(
        (await completeSession(mock.url, session.session_id, { status: 'failed' })).status,
        200,
      );
      assert.ok(Date.now() - started < 500, `took ${Date.now() - started} ms`);
    } finally {
      mock.chaos.reset();
    }
    await mock.callbacks.idle();
  });

  it('defines exactly the four payment faults of the spec', () => {
    assert.deepEqual(
      Object.entries(mock.chaos.snapshot())
        .map(([name, fault]) => [name, fault.off, fault.min, fault.max])
        .sort(),
      [
        ['payment_drop_rate', 0, 0, 1],
        ['payment_duplicate_rate', 0, 0, 1],
        ['payment_error_rate', 0, 0, 1],
        ['payment_latency_ms', 0, 0, 30_000],
      ],
    );
  });
});
