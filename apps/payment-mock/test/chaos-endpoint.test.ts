import { closeServer, createInternalServer, Health, listen } from '@flashmart/telemetry';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import {
  CHAOS_TOKEN,
  createSession,
  memoryLogger,
  seriesValue,
  startMock,
  type MemoryLogger,
  type RunningMock,
} from './helpers.ts';

// The internal port as src/main.ts wires it: /internal/chaos changes payment-mock's faults.
async function startInternal(mock: RunningMock, log: MemoryLogger) {
  const server: Server = createInternalServer({
    metrics: mock.metrics,
    health: new Health(),
    logger: log.logger,
    chaos: mock.chaos,
  });
  const { port } = await listen(server, 0, '127.0.0.1');
  return { url: `http://127.0.0.1:${port}/internal/chaos`, close: () => closeServer(server) };
}

const auth = { authorization: `Bearer ${CHAOS_TOKEN}` };

function chaosRequest(
  url: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = auth,
): Promise<Response> {
  return fetch(url, {
    method,
    headers: { ...headers, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe('/internal/chaos on payment-mock (AC-S1-05-13)', () => {
  let mock: RunningMock;
  let log: MemoryLogger;
  let internal: Awaited<ReturnType<typeof startInternal>>;

  before(async () => {
    log = memoryLogger();
    mock = await startMock({ logger: log.logger });
    internal = await startInternal(mock, log);
  });
  after(async () => {
    await internal.close();
    await mock.close();
  });

  it('refuses a missing or wrong token, a value out of range and an unknown fault', async () => {
    const attempts: [unknown, Record<string, string>, number, string | undefined][] = [
      [{ payment_error_rate: 1 }, {}, 401, undefined],
      [{ payment_error_rate: 1 }, { authorization: 'Bearer wrong-token' }, 401, undefined],
      [{ payment_error_rate: 1.5 }, auth, 400, 'invalid_faults'],
      [{ payment_error_rate: 0.5, unknown_fault: 1 }, auth, 400, 'invalid_faults'],
    ];
    for (const [body, headers, status, error] of attempts) {
      const res = await chaosRequest(internal.url, 'PUT', body, headers);
      assert.equal(res.status, status, JSON.stringify(body));
      const answer = (await res.json()) as { error: string; problems?: string[] };
      if (error !== undefined) {
        assert.equal(answer.error, error);
        assert.ok((answer.problems ?? []).length > 0);
      }
    }
    const res = await chaosRequest(internal.url, 'GET');
    assert.equal(res.status, 200);
    const { faults } = (await res.json()) as { faults: Record<string, { value: number }> };
    assert.deepEqual(
      Object.values(faults).map((fault) => fault.value),
      [0, 0, 0, 0],
    );
    assert.equal(log.events('chaos.toggled').length, 0, 'nothing was applied');
  });

  it('delays and fails POST /sessions, then recovers after DELETE (AC-S1-05-14, GD-2)', async () => {
    const gauge = (fault: string) =>
      seriesValue(mock.metrics, 'flashmart_chaos_fault_enabled', { fault });
    const put = await chaosRequest(internal.url, 'PUT', {
      payment_latency_ms: 2_000,
      payment_error_rate: 1,
    });
    assert.equal(put.status, 200);
    assert.equal(await gauge('payment_latency_ms'), 1);
    assert.equal(await gauge('payment_error_rate'), 1);
    const toggled = log.events('chaos.toggled');
    assert.deepEqual(
      toggled.map((l) => [l['level'], l['fault'], l['previous'], l['value']]),
      [
        ['warn', 'payment_latency_ms', 0, 2_000],
        ['warn', 'payment_error_rate', 0, 1],
      ],
    );

    const sessionsBefore = mock.sessions.size;
    let started = Date.now();
    const failed = await createSession(mock.url);
    assert.ok(Date.now() - started >= 1_990, `answered after ${Date.now() - started} ms`);
    assert.equal(failed.status, 503);
    assert.equal(((await failed.json()) as { error: string }).error, 'provider_unavailable');
    assert.equal(mock.sessions.size, sessionsBefore, 'no session was created');

    assert.equal((await chaosRequest(internal.url, 'DELETE')).status, 200);
    started = Date.now();
    const created = await createSession(mock.url);
    assert.equal(created.status, 201);
    assert.ok(Date.now() - started < 500, `answered after ${Date.now() - started} ms`);
    assert.equal(await gauge('payment_latency_ms'), 0);
    assert.equal(await gauge('payment_error_rate'), 0);
  });
});

describe('/internal/chaos with CHAOS_ENABLED=false (AC-S1-05-13)', () => {
  it('answers 404 to every method and keeps every fault off', async () => {
    const log = memoryLogger();
    const mock = await startMock({
      logger: log.logger,
      chaosEnabled: false,
      chaosToken: undefined,
    });
    const internal = await startInternal(mock, log);
    try {
      for (const method of ['GET', 'PUT', 'DELETE']) {
        const body = method === 'PUT' ? { payment_error_rate: 1 } : undefined;
        assert.equal((await chaosRequest(internal.url, method, body)).status, 404, method);
      }
      assert.equal(mock.chaos.value('payment_error_rate'), 0);
      assert.equal((await createSession(mock.url)).status, 201);
    } finally {
      await internal.close();
      await mock.close();
    }
  });
});
