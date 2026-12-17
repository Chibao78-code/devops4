import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import {
  createSession,
  pay,
  SECRET,
  startFakeApi,
  startMock,
  type ReceivedCallback,
  type RunningMock,
} from './helpers.ts';

let fakeApi: Awaited<ReturnType<typeof startFakeApi>>;
let mock: RunningMock;

before(async () => {
  fakeApi = await startFakeApi();
  mock = await startMock({ callbackUrl: fakeApi.url });
});
after(async () => {
  await mock.close();
  await fakeApi.close();
});

async function newSession(): Promise<{ session_id: string; pay_url: string }> {
  const res = await createSession(mock.url);
  assert.equal(res.status, 201);
  return (await res.json()) as { session_id: string; pay_url: string };
}

const lastCallback = (): ReceivedCallback => {
  const callback = fakeApi.received.at(-1);
  assert.ok(callback, 'a callback was received');
  return callback;
};

describe('POST /sessions (S1-05)', () => {
  it('creates a session with a same-origin pay_url', async () => {
    const session = await newSession();
    assert.equal(session.pay_url, `/pay/${session.session_id}`);
  });

  it('rejects invalid requests and return URLs to other sites', async () => {
    for (const body of [
      {},
      { order_id: 'x', amount_vnd: 1, return_url: '/orders/x' },
      { order_id: '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77', amount_vnd: 0, return_url: '/' },
      {
        order_id: '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77',
        amount_vnd: 1,
        return_url: '//evil.example',
      },
      {
        order_id: '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77',
        amount_vnd: 1,
        return_url: 'https://evil.example/',
      },
    ]) {
      assert.equal((await createSession(mock.url, body)).status, 400, JSON.stringify(body));
    }
  });
});

describe('payment page and outcome (S1-05)', () => {
  it('shows the payment page, never cached', async () => {
    const session = await newSession();
    const res = await fetch(`${mock.url}${session.pay_url}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    assert.match(await res.text(), /4\.990\.000 ₫/);
    assert.equal((await fetch(`${mock.url}/pay/unknown`)).status, 404);
  });

  it('redirects to the return URL and sends a callback signed with HMAC-SHA256 of the body', async () => {
    const session = await newSession();
    const res = await pay(mock.url, session.pay_url, 'success');
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/orders/6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77');
    await mock.callbacks.idle();

    const callback = lastCallback();
    assert.equal(
      callback.signature,
      createHmac('sha256', SECRET).update(callback.body).digest('hex'),
    );
    const payload = JSON.parse(callback.body) as Record<string, unknown>;
    assert.equal(payload['status'], 'succeeded');
    assert.equal(payload['session_id'], session.session_id);
    assert.equal(payload['order_id'], '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77');
    assert.equal(payload['amount_vnd'], 4_990_000);
    assert.match(String(payload['provider_txn_id']), /^pm_[0-9a-f-]{36}$/);
    assert.ok(!Number.isNaN(Date.parse(String(payload['occurred_at']))));
  });

  it('reports a declined payment as failed', async () => {
    const session = await newSession();
    assert.equal((await pay(mock.url, session.pay_url, 'failure')).status, 303);
    await mock.callbacks.idle();
    assert.equal((JSON.parse(lastCallback().body) as { status: string }).status, 'failed');
  });

  it('refuses to pay the same session twice and rejects unknown outcomes', async () => {
    const session = await newSession();
    assert.equal((await pay(mock.url, session.pay_url, 'maybe')).status, 400);
    assert.equal((await pay(mock.url, session.pay_url, 'success')).status, 303);
    assert.equal((await pay(mock.url, session.pay_url, 'success')).status, 409);
    await mock.callbacks.idle();
  });
});

describe('chaos on sessions (GD-2)', () => {
  it('answers 503 at payment_error_rate = 1 and waits payment_latency_ms', async () => {
    assert.equal(mock.chaos.update({ payment_error_rate: 1, payment_latency_ms: 150 }).ok, true);
    try {
      const started = Date.now();
      const res = await createSession(mock.url);
      assert.equal(res.status, 503);
      assert.ok(Date.now() - started >= 140, 'latency applied');
    } finally {
      mock.chaos.reset();
    }
    assert.equal((await createSession(mock.url)).status, 201);
  });

  it('defines the four payment faults of architecture.md section 8', () => {
    assert.deepEqual(Object.keys(mock.chaos.snapshot()).sort(), [
      'payment_drop_rate',
      'payment_duplicate_rate',
      'payment_error_rate',
      'payment_latency_ms',
    ]);
  });
});
