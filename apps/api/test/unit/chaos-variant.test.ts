import { Chaos, createLogger, createMetrics, type RoutedRequest } from '@flashmart/telemetry';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  apiFaults,
  userIdLabel,
  variantFaults,
  type ChaosVariant,
} from '../../src/chaos-variant.ts';
import { API_FAULTS } from '../../src/chaos.ts';
import { apiEnv } from '../../src/config.ts';

function setup(variant: ChaosVariant | undefined, enabled = true, appEnv = 'local') {
  const metrics = createMetrics({ version: 'test', commit: 'test', defaultMetrics: false });
  const chaos = new Chaos({
    faults: apiFaults(variant),
    initial: variantFaults(variant),
    appEnv,
    chaosEnabled: enabled,
    token: 'chaos-fixture-'.repeat(2),
    metrics,
    logger: createLogger({ service: 'api', env: 'local', version: 'test', level: 'silent' }),
  });
  return { metrics, chaos };
}

const request = (body: unknown) => ({ body }) as unknown as RoutedRequest;

describe('CHAOS_VARIANT (game day images)', () => {
  it('is unset unless the image sets oversell or cardinality', () => {
    const base = {
      POSTGRES_PASSWORD: 'x',
      PAYMENT_HMAC_SECRET: 'h'.repeat(32),
      JWT_SECRET: 'j'.repeat(32),
    };
    assert.equal(apiEnv.parse(base).CHAOS_VARIANT, undefined);
    assert.equal(apiEnv.parse({ ...base, CHAOS_VARIANT: 'oversell' }).CHAOS_VARIANT, 'oversell');
    assert.throws(() => apiEnv.parse({ ...base, CHAOS_VARIANT: 'everything' }));
  });

  it('oversell starts with the oversell switch on', () => {
    assert.deepEqual(variantFaults('oversell'), { oversell: 1 });
    assert.equal(setup('oversell').chaos.value('oversell'), 1);
    assert.equal(apiFaults('oversell'), API_FAULTS);
  });

  it('a normal image starts with every switch off and has no cardinality switch', () => {
    const { chaos } = setup(undefined);
    for (const name of Object.keys(API_FAULTS)) assert.equal(chaos.value(name), 0, name);
    assert.throws(() => chaos.value('http_user_id_label'), /unknown chaos fault/);
  });

  it('cardinality labels the HTTP histogram with user_id = customer_ref while on', async () => {
    const { metrics, chaos } = setup('cardinality');
    const labels = userIdLabel('cardinality', metrics, chaos);
    assert.ok(labels);
    assert.deepEqual(labels(request({ customer_ref: 'k6-run-7' })), { user_id: 'k6-run-7' });
    assert.deepEqual(labels(request(undefined)), {});
    metrics.httpServerDuration.observe(
      {
        method: 'POST',
        route: '/api/orders',
        status_code: '201',
        ...labels(request({ customer_ref: 'a' })),
      },
      0.1,
    );
    assert.match(
      await metrics.registry.metrics(),
      /http_server_request_duration_seconds_count\{.*user_id="a"\} 1/,
    );

    chaos.update({ http_user_id_label: 0 });
    assert.deepEqual(labels(request({ customer_ref: 'k6-run-7' })), {});
  });

  it('leaves the HTTP histogram alone without the variant, with chaos disabled or in production', () => {
    for (const [variant, enabled, appEnv] of [
      [undefined, true, 'local'],
      ['oversell', true, 'local'],
      ['cardinality', false, 'local'],
      ['cardinality', true, 'production'],
    ] as const) {
      const { metrics, chaos } = setup(variant, enabled, appEnv);
      const before = metrics.httpServerDuration;
      assert.equal(userIdLabel(variant, metrics, chaos), undefined);
      assert.equal(metrics.httpServerDuration, before);
      if (!chaos.enabled) assert.equal(chaos.value('oversell'), 0);
    }
  });
});
