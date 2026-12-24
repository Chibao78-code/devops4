import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Chaos, type FaultDefinition } from '../src/chaos.ts';
import { memoryLogger, seriesValue, testMetrics } from './helpers.ts';

const TOKEN = 'chaos-token-for-tests';
const faults: Record<string, FaultDefinition> = {
  payment_latency_ms: { description: 'extra latency', off: 0, min: 0, max: 60_000 },
  payment_error_rate: { description: 'share of failed calls', off: 0, min: 0, max: 1 },
};

function chaos(
  overrides: {
    appEnv?: string;
    chaosEnabled?: boolean;
    token?: string;
    initial?: Record<string, number>;
  } = {},
) {
  const metrics = testMetrics();
  const log = memoryLogger();
  const instance = new Chaos({
    faults,
    appEnv: overrides.appEnv ?? 'local',
    chaosEnabled: overrides.chaosEnabled ?? true,
    token: 'token' in overrides ? overrides.token : TOKEN,
    metrics,
    logger: log.logger,
    ...(overrides.initial === undefined ? {} : { initial: overrides.initial }),
  });
  return { instance, metrics, log };
}

describe('Chaos', () => {
  it('starts with every fault off and exported as 0', async () => {
    const { instance, metrics } = chaos();
    assert.equal(instance.value('payment_latency_ms'), 0);
    assert.equal(
      await seriesValue(metrics, 'flashmart_chaos_fault_enabled', { fault: 'payment_latency_ms' }),
      0,
    );
  });

  it('applies a change, logs chaos.toggled and sets the gauge', async () => {
    const { instance, metrics, log } = chaos();
    const result = instance.update({ payment_latency_ms: 8000, payment_error_rate: 0.3 });
    assert.equal(result.ok, true);
    assert.equal(instance.value('payment_latency_ms'), 8000);
    assert.equal(instance.value('payment_error_rate'), 0.3);
    assert.equal(
      await seriesValue(metrics, 'flashmart_chaos_fault_enabled', { fault: 'payment_error_rate' }),
      1,
    );
    const toggled = log.lines().filter((line) => line['event'] === 'chaos.toggled');
    assert.equal(toggled.length, 2);
    assert.deepEqual(
      {
        fault: toggled[0]?.['fault'],
        previous: toggled[0]?.['previous'],
        value: toggled[0]?.['value'],
      },
      { fault: 'payment_latency_ms', previous: 0, value: 8000 },
    );
  });

  it('rejects the whole update when one value is wrong', () => {
    const { instance } = chaos();
    const result = instance.update({ payment_latency_ms: 100, payment_error_rate: 2, nope: 1 });
    assert.deepEqual(result, {
      ok: false,
      problems: ['payment_error_rate: must be between 0 and 1', 'unknown fault "nope"'],
    });
    assert.equal(instance.value('payment_latency_ms'), 0);
    assert.equal(instance.update({ payment_latency_ms: '100' }).ok, false);
  });

  it('reset switches everything off', async () => {
    const { instance, metrics } = chaos();
    instance.update({ payment_latency_ms: 500 });
    instance.reset();
    assert.equal(instance.value('payment_latency_ms'), 0);
    assert.equal(
      await seriesValue(metrics, 'flashmart_chaos_fault_enabled', { fault: 'payment_latency_ms' }),
      0,
    );
  });

  it('is always off in production, even with CHAOS_ENABLED=true', () => {
    const { instance } = chaos({ appEnv: 'production' });
    assert.equal(instance.enabled, false);
    assert.equal(instance.update({ payment_latency_ms: 100 }).ok, false);
    assert.equal(instance.value('payment_latency_ms'), 0);
    assert.equal(instance.authorize(TOKEN), false);
  });

  it('is off unless CHAOS_ENABLED=true', () => {
    const { instance } = chaos({ chaosEnabled: false, token: undefined });
    assert.equal(instance.enabled, false);
  });

  it('refuses to start enabled without a long enough token', () => {
    assert.throws(() => chaos({ token: undefined }), /CHAOS_TOKEN/);
    assert.throws(() => chaos({ token: 'short' }), /CHAOS_TOKEN/);
  });

  it('authorizes only the configured token', () => {
    const { instance } = chaos();
    assert.equal(instance.authorize(TOKEN), true);
    assert.equal(instance.authorize('chaos-token-for-test'), false);
    assert.equal(instance.authorize(undefined), false);
  });

  it('applies initial values (a CHAOS_VARIANT image) when enabled, logged and exported', async () => {
    const { instance, metrics, log } = chaos({ initial: { payment_error_rate: 0.5 } });
    assert.equal(instance.value('payment_error_rate'), 0.5);
    assert.equal(
      await seriesValue(metrics, 'flashmart_chaos_fault_enabled', { fault: 'payment_error_rate' }),
      1,
    );
    assert.equal(log.lines().filter((line) => line['event'] === 'chaos.toggled').length, 1);
    assert.throws(() => chaos({ initial: { payment_error_rate: 5 } }), /invalid initial chaos/);
  });

  it('ignores initial values when chaos is disabled or in production', async () => {
    for (const overrides of [{ chaosEnabled: false }, { appEnv: 'production' }]) {
      const { instance, metrics } = chaos({ ...overrides, initial: { payment_error_rate: 0.5 } });
      assert.equal(instance.value('payment_error_rate'), 0);
      assert.equal(
        await seriesValue(metrics, 'flashmart_chaos_fault_enabled', {
          fault: 'payment_error_rate',
        }),
        0,
      );
    }
  });

  it('throws for a fault the service does not define', () => {
    assert.throws(() => chaos().instance.value('db_conn_leak'), /unknown chaos fault/);
  });

  it('refuses names of Object.prototype as unknown faults (AUD-backend-02)', async () => {
    const { instance, metrics, log } = chaos();
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      // JSON.parse, as the endpoint does: "__proto__" becomes an own key, not the prototype.
      const result = instance.update(JSON.parse(`{"${name}": 1}`) as Record<string, unknown>);
      assert.deepEqual(result, { ok: false, problems: [`unknown fault "${name}"`] });
      assert.equal(
        await seriesValue(metrics, 'flashmart_chaos_fault_enabled', { fault: name }),
        undefined,
      );
      assert.throws(() => instance.value(name), /unknown chaos fault/);
    }
    assert.equal(log.lines().filter((line) => line['event'] === 'chaos.toggled').length, 0);
  });
});
