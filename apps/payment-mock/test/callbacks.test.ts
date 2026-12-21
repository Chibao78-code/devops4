import { Chaos, createMetrics, runWithRequestContext } from '@flashmart/telemetry';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  backoffMs,
  CallbackDispatcher,
  serializeCallback,
  signCallback,
  type CallbackDelivery,
  type CallbackPayload,
  type DispatcherOptions,
} from '../src/callbacks.ts';
import { PAYMENT_FAULTS } from '../src/faults.ts';
import {
  CALLBACK_FIELDS,
  CHAOS_TOKEN,
  expectedSignature,
  memoryLogger,
  SECRET,
  seriesValue,
  startFakeApi,
  waitFor,
  type FakeApi,
} from './helpers.ts';

// The cross-check example of spec section 4.2 (fake key, documentation and unit tests only).
const VECTOR = {
  key: 'a'.repeat(32),
  timestamp: '1799141413',
  body: '{"provider_txn_id":"txn_0123456789abcdef0123456789abcdef","session_id":"3f1d2c4b-5a69-4e7f-8a1b-2c3d4e5f6a7b","order_id":"b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c","status":"succeeded","amount_vnd":1990000,"completed_at":"2027-01-05T09:30:12.345Z"}',
  signature: 'sha256=38410deeb240a2a4814236cb0755aacce5f07c8482099f079e647c36e9dcbf63',
  bodyOnly: 'sha256=0924f62bd991ddeaea9affff1416dfd6c6289380d9f13510ad9d7c0b33c77b7f',
};

const PAYLOAD: CallbackPayload = {
  provider_txn_id: 'txn_0123456789abcdef0123456789abcdef',
  session_id: '3f1d2c4b-5a69-4e7f-8a1b-2c3d4e5f6a7b',
  order_id: 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c',
  status: 'succeeded',
  amount_vnd: 1_990_000,
  completed_at: '2027-01-05T09:30:12.345Z',
};

let fakeApi: FakeApi;
before(async () => {
  fakeApi = await startFakeApi();
});
after(() => fakeApi.close());
beforeEach(() => fakeApi.reset());

/** Returns the values in order, then `rest` forever: sets every chaos draw of a test (BR-P55). */
function draws(values: number[], rest = 0.5): () => number {
  let index = 0;
  return () => values[index++] ?? rest;
}

function setup(
  faults: Record<string, number> = {},
  options: Partial<Omit<DispatcherOptions, 'chaos' | 'metrics' | 'logger'>> = {},
) {
  const metrics = createMetrics({ version: 'test', commit: 'test', defaultMetrics: false });
  const log = memoryLogger();
  const chaos = new Chaos({
    faults: PAYMENT_FAULTS,
    appEnv: 'local',
    chaosEnabled: true,
    token: CHAOS_TOKEN,
    metrics,
    logger: log.logger,
  });
  assert.equal(chaos.update(faults).ok, true);
  const dispatcher = new CallbackDispatcher({
    url: fakeApi.url,
    secret: SECRET,
    version: 'test',
    delayMs: 0,
    timeoutMs: 1_000,
    maxAttempts: 3,
    backoffBaseMs: 10,
    backoffMaxMs: 1_000,
    chaos,
    metrics,
    logger: log.logger,
    random: () => 0.5,
    ...options,
  });
  const ends: string[] = [];
  const delivery = (requestId = 'req-session-1'): CallbackDelivery => ({
    sessionId: PAYLOAD.session_id,
    orderId: PAYLOAD.order_id,
    providerTxnId: PAYLOAD.provider_txn_id,
    requestId,
    body: serializeCallback(PAYLOAD),
    onEnd: (end) => ends.push(end),
  });
  return { dispatcher, log, metrics, chaos, ends, delivery };
}

const clientCalls = (metrics: ReturnType<typeof setup>['metrics'], outcome: string) =>
  seriesValue(metrics, 'flashmart_http_client_request_duration_seconds_count', {
    target: 'api',
    operation: 'payment_callback',
    outcome,
  }).then((value) => value ?? 0);

describe('signCallback and serializeCallback (spec section 4.2, AC-S1-05-12)', () => {
  it('signs the spec example exactly: sha256= + hex HMAC of timestamp + "." + body', () => {
    assert.equal(signCallback(VECTOR.timestamp, VECTOR.body, VECTOR.key), VECTOR.signature);
    assert.notEqual(signCallback(VECTOR.timestamp, VECTOR.body, VECTOR.key), VECTOR.bodyOnly);
  });

  it('serializes the six fields in contract order, the 244 bytes of the spec example', () => {
    const body = serializeCallback(PAYLOAD);
    assert.equal(body, VECTOR.body);
    assert.equal(Buffer.byteLength(body), 244);
    assert.deepEqual(Object.keys(JSON.parse(body) as object), CALLBACK_FIELDS);
  });
});

describe('backoffMs (BR-P14)', () => {
  it('waits min(BASE * 2^(n-1), MAX): 2, 4, 8, 16, 32, 64, 120 s by default', () => {
    assert.deepEqual(
      [1, 2, 3, 4, 5, 6, 7].map((n) => backoffMs(n, 2_000, 120_000)),
      [2_000, 4_000, 8_000, 16_000, 32_000, 64_000, 120_000],
    );
    assert.deepEqual(
      [1, 2].map((n) => backoffMs(n, 200, 120_000)),
      [200, 400],
    );
  });
});

describe('CallbackDispatcher delivery', () => {
  it('waits the delay, then sends the signed body with attempt and request id headers', async () => {
    const { dispatcher, log, metrics, ends, delivery } = setup({}, { delayMs: 200 });
    const started = Date.now();
    assert.equal(dispatcher.dispatch(delivery()), 'scheduled');
    assert.equal(dispatcher.pending, 1);
    await dispatcher.idle();

    assert.equal(fakeApi.received.length, 1);
    const [callback] = fakeApi.received;
    assert.ok(callback);
    assert.ok(callback.at - started >= 190, `first attempt after ${callback.at - started} ms`);
    assert.equal(callback.body, VECTOR.body);
    assert.equal(callback.contentType, 'application/json');
    assert.equal(callback.userAgent, 'flashmart-payment-mock/test');
    assert.equal(callback.attempt, '1');
    assert.equal(callback.requestId, 'req-session-1');
    assert.match(callback.timestamp ?? '', /^[0-9]{1,12}$/);
    assert.ok(Math.abs(Number(callback.timestamp) - Date.now() / 1000) <= 5);
    assert.equal(callback.signature, expectedSignature(callback.timestamp ?? '', callback.body));

    const [delivered] = log.events('payment.callback.delivered');
    assert.equal(delivered?.['msg'], 'payment.callback.delivered');
    assert.equal(delivered?.['level'], 'info');
    assert.equal(delivered?.['order_id'], PAYLOAD.order_id);
    assert.equal(delivered?.['session_id'], PAYLOAD.session_id);
    assert.equal(delivered?.['provider_txn_id'], PAYLOAD.provider_txn_id);
    assert.equal(delivered?.['attempt'], 1);
    assert.equal(delivered?.['status_code'], 200);
    assert.ok(Number.isInteger(delivered?.['duration_ms']));
    assert.equal(delivered?.['chaos_duplicate'], false);
    assert.deepEqual(ends, ['delivered']);
    assert.equal(await clientCalls(metrics, 'success'), 1, 'D4: one client call measured');
  });

  it('retries 500, 500, 200 after 200 ms and 400 ms with the same bytes (AC-S1-05-08)', async () => {
    fakeApi.answers.push(500, 500);
    const { dispatcher, log, metrics, delivery } = setup({}, { backoffBaseMs: 200 });
    dispatcher.dispatch(delivery());
    await dispatcher.idle();

    const { received } = fakeApi;
    assert.equal(received.length, 3);
    const gaps = [received[1]!.at - received[0]!.at, received[2]!.at - received[1]!.at];
    assert.ok(Math.abs(gaps[0]! - 200) <= 150, `gap ${gaps[0]} ms`);
    assert.ok(Math.abs(gaps[1]! - 400) <= 150, `gap ${gaps[1]} ms`);
    assert.deepEqual(
      received.map((c) => c.attempt),
      ['1', '2', '3'],
    );
    for (const callback of received) {
      assert.equal(callback.body, VECTOR.body, 'same bytes on every attempt (BR-P11)');
      assert.equal(callback.signature, expectedSignature(callback.timestamp ?? '', callback.body));
    }

    const failed = log.events('payment.callback.attempt_failed');
    assert.deepEqual(
      failed.map((l) => [l['level'], l['attempt'], l['reason'], l['status_code']]),
      [
        ['warn', 1, 'http_500', 500],
        ['warn', 2, 'http_500', 500],
      ],
    );
    assert.deepEqual(
      failed.map((l) => l['next_attempt_in_ms']),
      [200, 400],
    );
    assert.equal(log.events('payment.callback.delivered').length, 1);
    assert.equal(await clientCalls(metrics, 'error'), 2);
    assert.equal(await clientCalls(metrics, 'success'), 1);
  });

  it('retries a 4xx too: only a 2xx ends the delivery (BR-P13)', async () => {
    fakeApi.answers.push(401, 409);
    const { dispatcher, log, delivery } = setup();
    dispatcher.dispatch(delivery());
    await dispatcher.idle();
    assert.equal(fakeApi.received.length, 3);
    assert.deepEqual(
      log.events('payment.callback.attempt_failed').map((l) => l['reason']),
      ['http_401', 'http_409'],
    );
  });

  it('gives up after the last attempt when the api always answers 503 (AC-S1-05-09)', async () => {
    fakeApi.fallback = 503;
    const { dispatcher, log, ends, delivery } = setup();
    dispatcher.dispatch(delivery());
    await dispatcher.idle();
    await sleep(100);
    assert.equal(fakeApi.received.length, 3, 'no request after the last attempt');

    const failed = log.events('payment.callback.attempt_failed');
    assert.deepEqual(
      failed.map((l) => l['next_attempt_in_ms']),
      [10, 20, null],
    );
    const [gaveUp] = log.events('payment.callback.gave_up');
    assert.equal(gaveUp?.['level'], 'error');
    assert.equal(gaveUp?.['attempts'], 3);
    assert.equal(gaveUp?.['session_id'], PAYLOAD.session_id);
    assert.equal(gaveUp?.['order_id'], PAYLOAD.order_id);
    assert.equal(gaveUp?.['provider_txn_id'], PAYLOAD.provider_txn_id);
    assert.deepEqual(ends, ['gave_up']);
  });

  it('counts an attempt with no answer within the timeout as failed (AC-S1-05-09)', async () => {
    fakeApi.fallback = 'hang';
    const { dispatcher, log, metrics, delivery } = setup({}, { timeoutMs: 200 });
    dispatcher.dispatch(delivery());
    await dispatcher.idle();
    assert.equal(fakeApi.received.length, 3);
    assert.deepEqual(
      log.events('payment.callback.attempt_failed').map((l) => [l['reason'], l['status_code']]),
      [
        ['timeout', null],
        ['timeout', null],
        ['timeout', null],
      ],
    );
    assert.equal(log.events('payment.callback.gave_up')[0]?.['attempts'], 3);
    assert.equal(await clientCalls(metrics, 'timeout'), 3);
  });

  it('reports a closed connection as a network error and retries it', async () => {
    fakeApi.answers.push('reset');
    const { dispatcher, log, delivery } = setup();
    dispatcher.dispatch(delivery());
    await dispatcher.idle();
    assert.equal(fakeApi.received.length, 2);
    assert.deepEqual(
      log.events('payment.callback.attempt_failed').map((l) => l['reason']),
      ['network'],
    );
    assert.equal(log.events('payment.callback.delivered').length, 1);
  });

  it('runs in the request context of the session, whoever completed it (BR-P17)', async () => {
    fakeApi.answers.push(500);
    const { dispatcher, log, delivery } = setup();
    runWithRequestContext({ requestId: 'req-buyer-click' }, () =>
      dispatcher.dispatch(delivery('req-session-7')),
    );
    await dispatcher.idle();
    assert.deepEqual(
      fakeApi.received.map((c) => c.requestId),
      ['req-session-7', 'req-session-7'],
    );
    const callbackLines = log.lines().filter((l) => String(l['event']).startsWith('payment.'));
    assert.equal(callbackLines.length, 2);
    for (const line of callbackLines) assert.equal(line['request_id'], 'req-session-7');
  });
});

describe('CallbackDispatcher chaos (BR-P12, BR-P52 to BR-P54)', () => {
  it('payment_error_rate = 1: no request, chaos_error on every attempt, then gave_up (AC-S1-05-15)', async () => {
    const { dispatcher, log, metrics, delivery } = setup({ payment_error_rate: 1 });
    dispatcher.dispatch(delivery());
    await dispatcher.idle();
    assert.equal(fakeApi.received.length, 0);
    const failed = log.events('payment.callback.attempt_failed');
    assert.deepEqual(
      failed.map((l) => [l['attempt'], l['reason']]),
      [
        [1, 'chaos_error'],
        [2, 'chaos_error'],
        [3, 'chaos_error'],
      ],
    );
    assert.equal(log.events('payment.callback.gave_up')[0]?.['attempts'], 3);
    assert.equal(await clientCalls(metrics, 'error'), 0, 'blocked attempts are not measured');
  });

  it('payment_latency_ms comes before each attempt and is not part of its timeout', async () => {
    const { dispatcher, log, delivery } = setup({ payment_latency_ms: 300 }, { timeoutMs: 200 });
    const started = Date.now();
    dispatcher.dispatch(delivery());
    await dispatcher.idle();
    assert.equal(fakeApi.received.length, 1);
    assert.ok(fakeApi.received[0]!.at - started >= 290, 'latency applied before the attempt');
    assert.equal(log.events('payment.callback.delivered').length, 1, 'no timeout');
  });

  it('payment_duplicate_rate = 1: one more copy with attempt + 1 and a new signature (AC-S1-05-16)', async () => {
    const { dispatcher, log, ends, delivery } = setup({ payment_duplicate_rate: 1 });
    dispatcher.dispatch(delivery());
    await dispatcher.idle();
    assert.equal(fakeApi.received.length, 2);
    const [first, copy] = fakeApi.received;
    assert.equal(copy?.body, first?.body);
    assert.deepEqual([first?.attempt, copy?.attempt], ['1', '2']);
    assert.equal(copy?.signature, expectedSignature(copy?.timestamp ?? '', copy?.body ?? ''));
    assert.deepEqual(
      log.events('payment.callback.delivered').map((l) => [l['attempt'], l['chaos_duplicate']]),
      [
        [1, false],
        [2, true],
      ],
    );
    assert.deepEqual(ends, ['delivered']);
  });

  it('the duplicate gets no chaos latency or error and is not retried (BR-P53, A-22)', async () => {
    // Draws: drop (rate 0), error on attempt 1 (0.7 >= 0.5: sent), duplicate (0.1 < 1: yes).
    // Any further draw is 0.1, which would fail an error check at rate 0.5.
    const { dispatcher, log, delivery } = setup(
      { payment_error_rate: 0.5, payment_duplicate_rate: 1, payment_latency_ms: 300 },
      { random: draws([0.9, 0.7, 0.1], 0.1) },
    );
    fakeApi.answers.push(200, 500);
    dispatcher.dispatch(delivery());
    await dispatcher.idle();
    assert.equal(fakeApi.received.length, 2);
    const gap = fakeApi.received[1]!.at - fakeApi.received[0]!.at;
    assert.ok(gap < 250, `the copy followed after ${gap} ms, without the 300 ms latency`);
    const failed = log.events('payment.callback.attempt_failed');
    assert.deepEqual(
      failed.map((l) => [l['attempt'], l['reason'], l['next_attempt_in_ms']]),
      [[2, 'http_500', null]],
    );
    assert.equal(log.events('payment.callback.gave_up').length, 0);
  });

  it('payment_drop_rate = 1: nothing is sent and the drop is logged once (AC-S1-05-16)', async () => {
    const { dispatcher, log, ends, delivery } = setup({ payment_drop_rate: 1 }, { delayMs: 50 });
    assert.equal(dispatcher.dispatch(delivery()), 'dropped');
    assert.equal(dispatcher.pending, 0, 'no delivery left that could still send');
    await sleep(250);
    assert.equal(fakeApi.received.length, 0);
    const [dropped] = log.events('payment.callback.dropped');
    assert.equal(dropped?.['level'], 'warn');
    assert.equal(dropped?.['provider_txn_id'], PAYLOAD.provider_txn_id);
    assert.equal(dropped?.['session_id'], PAYLOAD.session_id);
    assert.equal(dropped?.['order_id'], PAYLOAD.order_id);
    assert.equal(dropped?.['request_id'], 'req-session-1');
    assert.deepEqual(ends, [], 'the caller records a dropped callback itself');
  });
});

describe('CallbackDispatcher shutdown (BR-P18)', () => {
  it('abandons callbacks waiting for their delay or their next attempt and logs the count', async () => {
    fakeApi.fallback = 500;
    const waitingDelay = setup({}, { delayMs: 60_000 });
    const waitingRetry = setup({}, { backoffBaseMs: 60_000 });
    waitingDelay.dispatcher.dispatch(waitingDelay.delivery());
    waitingRetry.dispatcher.dispatch(waitingRetry.delivery());
    waitingRetry.dispatcher.dispatch(waitingRetry.delivery('req-session-2'));
    await waitFor(() => fakeApi.received.length === 2);

    const started = Date.now();
    await Promise.all([waitingDelay.dispatcher.close(), waitingRetry.dispatcher.close()]);
    assert.ok(Date.now() - started < 1_000, 'did not wait for the delay or the backoff');
    assert.equal(fakeApi.received.length, 2, 'no attempt starts after close()');
    assert.deepEqual(waitingDelay.ends, ['abandoned']);
    assert.deepEqual(waitingRetry.ends, ['abandoned', 'abandoned']);
    const [abandoned] = waitingRetry.log.events('payment.callback.abandoned');
    assert.equal(abandoned?.['level'], 'warn');
    assert.equal(abandoned?.['count'], 2);
    assert.equal(waitingDelay.log.events('payment.callback.abandoned')[0]?.['count'], 1);
  });

  it('lets an attempt already in flight finish', async () => {
    fakeApi.answers.push({ status: 200, delayMs: 200 });
    const { dispatcher, log, ends, delivery } = setup();
    dispatcher.dispatch(delivery());
    await waitFor(() => fakeApi.received.length === 1);
    await dispatcher.close();
    assert.deepEqual(ends, ['delivered']);
    assert.equal(log.events('payment.callback.abandoned').length, 0);
  });
});
