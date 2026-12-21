import { ConfigError, loadConfig } from '@flashmart/telemetry';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { paymentMockEnv } from '../src/config.ts';

const SECRET = 'x'.repeat(32);

function problemsOf(env: Record<string, string>): string[] {
  try {
    loadConfig(paymentMockEnv, { PAYMENT_HMAC_SECRET: SECRET, ...env });
  } catch (err) {
    if (err instanceof ConfigError) return err.problems;
    throw err;
  }
  return [];
}

describe('payment-mock configuration (spec section 3.1)', () => {
  it('uses the defaults of the spec', () => {
    const config = loadConfig(paymentMockEnv, { PAYMENT_HMAC_SECRET: SECRET });
    assert.equal(config.PORT, 4002);
    assert.equal(config.INTERNAL_PORT, 9404);
    assert.equal(config.API_CALLBACK_URL, 'http://127.0.0.1:4000/api/payments/callback');
    assert.equal(config.PAYMENT_CALLBACK_DELAY_MS, 1_000);
    assert.equal(config.PAYMENT_CALLBACK_TIMEOUT_MS, 5_000);
    assert.equal(config.PAYMENT_CALLBACK_MAX_ATTEMPTS, 8);
    assert.equal(config.PAYMENT_CALLBACK_BACKOFF_BASE_MS, 2_000);
    assert.equal(config.PAYMENT_CALLBACK_BACKOFF_MAX_MS, 120_000);
  });

  it('accepts the limits themselves', () => {
    const limits: Record<string, string>[] = [
      { PAYMENT_CALLBACK_DELAY_MS: '0' },
      { PAYMENT_CALLBACK_DELAY_MS: '60000' },
      { PAYMENT_CALLBACK_TIMEOUT_MS: '1000' },
      { PAYMENT_CALLBACK_TIMEOUT_MS: '30000' },
      { PAYMENT_CALLBACK_MAX_ATTEMPTS: '1' },
      { PAYMENT_CALLBACK_MAX_ATTEMPTS: '20' },
      { PAYMENT_CALLBACK_BACKOFF_BASE_MS: '100', PAYMENT_CALLBACK_BACKOFF_MAX_MS: '100' },
      { PAYMENT_CALLBACK_BACKOFF_BASE_MS: '60000', PAYMENT_CALLBACK_BACKOFF_MAX_MS: '600000' },
      { API_CALLBACK_URL: 'https://api.example.test/api/payments/callback' },
    ];
    for (const env of limits) {
      assert.deepEqual(problemsOf(env), [], JSON.stringify(env));
    }
  });

  it('refuses values outside the limits and names the variable', () => {
    const cases: [Record<string, string>, string][] = [
      [{ PAYMENT_HMAC_SECRET: 'x'.repeat(31) }, 'PAYMENT_HMAC_SECRET'],
      [{ API_CALLBACK_URL: 'ftp://127.0.0.1/api/payments/callback' }, 'API_CALLBACK_URL'],
      [{ API_CALLBACK_URL: 'not a url' }, 'API_CALLBACK_URL'],
      [{ PAYMENT_CALLBACK_DELAY_MS: '-1' }, 'PAYMENT_CALLBACK_DELAY_MS'],
      [{ PAYMENT_CALLBACK_DELAY_MS: '60001' }, 'PAYMENT_CALLBACK_DELAY_MS'],
      [{ PAYMENT_CALLBACK_TIMEOUT_MS: '999' }, 'PAYMENT_CALLBACK_TIMEOUT_MS'],
      [{ PAYMENT_CALLBACK_TIMEOUT_MS: '30001' }, 'PAYMENT_CALLBACK_TIMEOUT_MS'],
      [{ PAYMENT_CALLBACK_MAX_ATTEMPTS: '0' }, 'PAYMENT_CALLBACK_MAX_ATTEMPTS'],
      [{ PAYMENT_CALLBACK_MAX_ATTEMPTS: '21' }, 'PAYMENT_CALLBACK_MAX_ATTEMPTS'],
      [{ PAYMENT_CALLBACK_BACKOFF_BASE_MS: '99' }, 'PAYMENT_CALLBACK_BACKOFF_BASE_MS'],
      [{ PAYMENT_CALLBACK_BACKOFF_BASE_MS: '60001' }, 'PAYMENT_CALLBACK_BACKOFF_BASE_MS'],
      [{ PAYMENT_CALLBACK_BACKOFF_MAX_MS: '600001' }, 'PAYMENT_CALLBACK_BACKOFF_MAX_MS'],
      [
        { PAYMENT_CALLBACK_BACKOFF_BASE_MS: '5000', PAYMENT_CALLBACK_BACKOFF_MAX_MS: '4999' },
        'PAYMENT_CALLBACK_BACKOFF_MAX_MS',
      ],
    ];
    for (const [env, variable] of cases) {
      const problems = problemsOf(env);
      assert.ok(
        problems.some((problem) => problem.startsWith(`${variable}:`)),
        `${JSON.stringify(env)}: ${JSON.stringify(problems)}`,
      );
    }
  });
});
