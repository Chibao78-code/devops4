import { ConfigError, loadConfig } from '@flashmart/telemetry';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { apiEnv } from '../../src/config.ts';

const required = {
  POSTGRES_PASSWORD: 'unit-test-postgres-password',
  PAYMENT_HMAC_SECRET: 'unit-test-hmac-secret-0123456789-abcdef',
  JWT_SECRET: 'unit-test-jwt-secret-0123456789-abcdef',
};

function problems(env: Record<string, string>): string[] {
  try {
    loadConfig(apiEnv, { ...required, ...env });
  } catch (err) {
    assert.ok(err instanceof ConfigError);
    return err.problems;
  }
  assert.fail('expected a ConfigError');
}

describe('api configuration of S1-08 (spec section 2.1)', () => {
  it('has the defaults of the spec', () => {
    const config = loadConfig(apiEnv, required);
    assert.equal(config.RATE_LIMIT_WINDOW_SECONDS, 60);
    assert.equal(config.RATE_LIMIT_ORDERS_PER_CUSTOMER, 10);
    assert.equal(config.RATE_LIMIT_ORDERS_PER_IP, 1_200);
    assert.equal(config.RATE_LIMIT_LOGIN_PER_IP, 5);
    assert.equal(config.CLIENT_IP_HEADER, 'x-forwarded-for');
    assert.deepEqual(config.TRUSTED_PROXY_CIDRS, [
      { address: '127.0.0.1', prefix: 32, family: 'ipv4' },
      { address: '::1', prefix: 128, family: 'ipv6' },
    ]);
  });

  it('reads the staging settings', () => {
    const config = loadConfig(apiEnv, {
      ...required,
      TRUSTED_PROXY_CIDRS: '10.89.0.10/32',
      CLIENT_IP_HEADER: 'cloudfront-viewer-address',
      RATE_LIMIT_ORDERS_PER_IP: '50000',
    });
    assert.deepEqual(config.TRUSTED_PROXY_CIDRS, [
      { address: '10.89.0.10', prefix: 32, family: 'ipv4' },
    ]);
    assert.equal(config.CLIENT_IP_HEADER, 'cloudfront-viewer-address');
    assert.equal(config.RATE_LIMIT_ORDERS_PER_IP, 50_000);
  });

  it('requires a JWT_SECRET of at least 32 characters and never prints it', () => {
    const withoutSecret = {
      POSTGRES_PASSWORD: required.POSTGRES_PASSWORD,
      PAYMENT_HMAC_SECRET: required.PAYMENT_HMAC_SECRET,
    };
    assert.throws(() => loadConfig(apiEnv, withoutSecret), ConfigError);
    const found = problems({ JWT_SECRET: 'short-secret-value' });
    assert.equal(found.length, 1);
    assert.match(found[0] ?? '', /^JWT_SECRET: /);
    assert.doesNotMatch(found.join('\n'), /short-secret-value/);
  });

  it('refuses limits out of range, a bad CIDR list and an unknown header, naming only the variable', () => {
    const found = problems({
      RATE_LIMIT_WINDOW_SECONDS: '0',
      RATE_LIMIT_ORDERS_PER_CUSTOMER: '100001',
      RATE_LIMIT_ORDERS_PER_IP: '1.5',
      RATE_LIMIT_LOGIN_PER_IP: '1001',
      TRUSTED_PROXY_CIDRS: '192.0.2.55',
      CLIENT_IP_HEADER: 'x-real-ip',
    });
    assert.deepEqual(found.map((problem) => problem.split(':')[0]).sort(), [
      'CLIENT_IP_HEADER',
      'RATE_LIMIT_LOGIN_PER_IP',
      'RATE_LIMIT_ORDERS_PER_CUSTOMER',
      'RATE_LIMIT_ORDERS_PER_IP',
      'RATE_LIMIT_WINDOW_SECONDS',
      'TRUSTED_PROXY_CIDRS',
    ]);
    assert.doesNotMatch(found.join('\n'), /192\.0\.2\.55|x-real-ip/);
  });
});

describe('STOCK_GATE_* (GD-1 action item)', () => {
  it('keeps the Redis stock gate off unless STOCK_GATE_ENABLED=true', () => {
    const off = loadConfig(apiEnv, required);
    assert.equal(off.STOCK_GATE_ENABLED, false);
    assert.equal(off.STOCK_GATE_TTL_SECONDS, 30);
    const on = loadConfig(apiEnv, {
      ...required,
      STOCK_GATE_ENABLED: 'true',
      STOCK_GATE_TTL_SECONDS: '5',
    });
    assert.equal(on.STOCK_GATE_ENABLED, true);
    assert.equal(on.STOCK_GATE_TTL_SECONDS, 5);
    assert.deepEqual(
      problems({ STOCK_GATE_TTL_SECONDS: '0' }).map((problem) => problem.split(':')[0]),
      ['STOCK_GATE_TTL_SECONDS'],
    );
  });
});
