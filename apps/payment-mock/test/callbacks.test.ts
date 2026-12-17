import { Chaos, createMetrics } from '@flashmart/telemetry';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { CallbackDispatcher, sign, type CallbackPayload } from '../src/callbacks.ts';
import { PAYMENT_FAULTS } from '../src/faults.ts';
import { SECRET, silentLogger, startFakeApi } from './helpers.ts';

let fakeApi: Awaited<ReturnType<typeof startFakeApi>>;
before(async () => {
  fakeApi = await startFakeApi();
});
after(() => fakeApi.close());
beforeEach(() => {
  fakeApi.received.length = 0;
  fakeApi.statuses.length = 0;
});

const payload: CallbackPayload = {
  provider_txn_id: 'pm_1',
  session_id: 's1',
  order_id: '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77',
  amount_vnd: 100,
  status: 'succeeded',
  occurred_at: '2027-01-05T09:30:12.345Z',
};

function dispatcher(
  faults: Record<string, number> = {},
  options: { url?: string; attempts?: number } = {},
) {
  const metrics = createMetrics({ version: 't', commit: 't', defaultMetrics: false });
  const chaos = new Chaos({
    faults: PAYMENT_FAULTS,
    appEnv: 'local',
    chaosEnabled: true,
    token: 'callbacks-test-chaos-token',
    metrics,
    logger: silentLogger,
  });
  assert.equal(chaos.update(faults).ok, true);
  return new CallbackDispatcher({
    url: options.url ?? fakeApi.url,
    secret: SECRET,
    timeoutMs: 1_000,
    maxAttempts: options.attempts ?? 3,
    retryBaseMs: 10,
    chaos,
    metrics,
    logger: silentLogger,
    random: () => 0.5,
  });
}

describe('sign', () => {
  it('is the hex HMAC-SHA256 of the body', () => {
    assert.equal(
      sign('{"a":1}', SECRET),
      createHmac('sha256', SECRET).update('{"a":1}').digest('hex'),
    );
  });
});

describe('CallbackDispatcher', () => {
  it('delivers the payload once with a valid signature', async () => {
    const d = dispatcher();
    d.dispatch(payload);
    await d.idle();
    assert.equal(fakeApi.received.length, 1);
    const [callback] = fakeApi.received;
    assert.deepEqual(JSON.parse(callback?.body ?? ''), payload);
    assert.equal(callback?.signature, sign(callback?.body ?? '', SECRET));
  });

  it('retries 5xx with backoff until the api accepts', async () => {
    fakeApi.statuses.push(500, 503);
    const d = dispatcher();
    d.dispatch(payload);
    await d.idle();
    assert.equal(fakeApi.received.length, 3);
    assert.equal(new Set(fakeApi.received.map((c) => c.body)).size, 1, 'same body every time');
  });

  it('stops at the first 4xx: the api will not change its mind', async () => {
    fakeApi.statuses.push(401);
    const d = dispatcher();
    d.dispatch(payload);
    await d.idle();
    assert.equal(fakeApi.received.length, 1);
  });

  it('gives up after the last attempt when the api is unreachable', async () => {
    const d = dispatcher({}, { url: 'http://127.0.0.1:1/api/payments/callback', attempts: 2 });
    d.dispatch(payload);
    await d.idle();
    assert.equal(d.pending, 0);
  });

  it('chaos: payment_drop_rate = 1 sends nothing', async () => {
    const d = dispatcher({ payment_drop_rate: 1 });
    d.dispatch(payload);
    await d.idle();
    assert.equal(fakeApi.received.length, 0);
  });

  it('chaos: payment_duplicate_rate = 1 sends the same callback twice', async () => {
    const d = dispatcher({ payment_duplicate_rate: 1 });
    d.dispatch(payload);
    await d.idle();
    assert.equal(fakeApi.received.length, 2);
    assert.equal(fakeApi.received[0]?.body, fakeApi.received[1]?.body);
  });

  it('chaos: payment_error_rate = 1 fails every attempt without sending', async () => {
    const d = dispatcher({ payment_error_rate: 1 });
    d.dispatch(payload);
    await d.idle();
    assert.equal(fakeApi.received.length, 0);
  });

  it('close() cancels a retry that is waiting', async () => {
    fakeApi.statuses.push(500);
    const metrics = createMetrics({ version: 't', commit: 't', defaultMetrics: false });
    const d = new CallbackDispatcher({
      url: fakeApi.url,
      secret: SECRET,
      timeoutMs: 1_000,
      maxAttempts: 3,
      retryBaseMs: 60_000,
      chaos: new Chaos({
        faults: PAYMENT_FAULTS,
        appEnv: 'local',
        chaosEnabled: false,
        token: undefined,
        metrics,
        logger: silentLogger,
      }),
      metrics,
      logger: silentLogger,
    });
    d.dispatch(payload);
    while (fakeApi.received.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    const started = Date.now();
    await d.close();
    assert.ok(Date.now() - started < 1_000, 'did not wait for the 60 s backoff');
    assert.equal(fakeApi.received.length, 1);
  });
});
