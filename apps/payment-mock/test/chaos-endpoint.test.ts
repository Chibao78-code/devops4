import { closeServer, createInternalServer, Health, listen } from '@flashmart/telemetry';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import {
  CHAOS_TOKEN,
  createSession,
  silentLogger,
  startMock,
  type RunningMock,
} from './helpers.ts';

// The internal port as src/main.ts wires it: /internal/chaos changes payment-mock's faults.
let mock: RunningMock;
let internal: ReturnType<typeof createInternalServer>;
let internalUrl = '';

before(async () => {
  mock = await startMock();
  internal = createInternalServer({
    metrics: mock.metrics,
    health: new Health(),
    logger: silentLogger,
    chaos: mock.chaos,
  });
  internalUrl = `http://127.0.0.1:${(await listen(internal, 0, '127.0.0.1')).port}`;
});
after(async () => {
  await closeServer(internal);
  await mock.close();
});

const auth = { authorization: `Bearer ${CHAOS_TOKEN}` };

function putFaults(body: unknown, headers: Record<string, string> = auth): Promise<Response> {
  return fetch(`${internalUrl}/internal/chaos`, {
    method: 'PUT',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('PUT /internal/chaos on payment-mock (S1-05)', () => {
  it('needs the chaos token', async () => {
    assert.equal((await putFaults({ payment_error_rate: 1 }, {})).status, 401);
    assert.equal(
      (await putFaults({ payment_error_rate: 1 }, { authorization: 'Bearer wrong' })).status,
      401,
    );
    assert.equal(mock.chaos.value('payment_error_rate'), 0);
  });

  it('turns the gateway faults on and off, and exports them as metrics', async () => {
    assert.equal((await putFaults({ payment_error_rate: 1 })).status, 200);
    assert.equal((await createSession(mock.url)).status, 503);
    const metrics = await (await fetch(`${internalUrl}/metrics`)).text();
    assert.match(metrics, /flashmart_chaos_fault_enabled\{fault="payment_error_rate"\} 1/);

    const reset = await fetch(`${internalUrl}/internal/chaos`, { method: 'DELETE', headers: auth });
    assert.equal(reset.status, 200);
    assert.equal((await createSession(mock.url)).status, 201);
  });

  it('refuses values outside the allowed range', async () => {
    const res = await putFaults({ payment_error_rate: 1.5 });
    assert.equal(res.status, 400);
    assert.equal(mock.chaos.value('payment_error_rate'), 0);
  });
});
