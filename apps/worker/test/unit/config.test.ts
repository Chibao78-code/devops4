import { ConfigError, loadConfig } from '@flashmart/telemetry';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { workerEnv } from '../../src/config.ts';

const required = {
  POSTGRES_PASSWORD: 'local-only',
  REVALIDATE_TOKEN: 'revalidate-token-0123456789',
};

describe('workerEnv', () => {
  it('defaults to the local ports and addresses of the spec', () => {
    const config = loadConfig(workerEnv, required);
    assert.equal(config.INTERNAL_PORT, 9403);
    assert.equal(config.REDIS_URL, 'redis://127.0.0.1:6379');
    assert.equal(config.SMTP_HOST, '127.0.0.1');
    assert.equal(config.SMTP_PORT, 1025);
    assert.equal(config.EMAIL_TO, 'customer@flashmart.test');
    assert.equal(config.EMAIL_FROM, 'FlashMart <no-reply@flashmart.test>');
    assert.equal(config.WEB_REVALIDATE_URL, 'http://127.0.0.1:9401/internal/revalidate');
    assert.equal(config.CDN_INVALIDATION_MODE, 'log');
    assert.equal(config.CLOUDFRONT_DISTRIBUTION_ID, undefined);
  });

  it('needs the database password and a revalidate token of at least 16 characters', () => {
    for (const env of [{}, { ...required, REVALIDATE_TOKEN: 'short' }]) {
      assert.throws(() => loadConfig(workerEnv, env), ConfigError);
    }
    try {
      loadConfig(workerEnv, { ...required, REVALIDATE_TOKEN: 'short' });
    } catch (err) {
      assert.ok(err instanceof ConfigError);
      assert.match(err.problems.join('\n'), /^REVALIDATE_TOKEN:/m);
      assert.doesNotMatch(err.message, /short/, 'the value is never printed');
    }
  });

  it('needs a distribution id in cloudfront mode', () => {
    assert.throws(
      () => loadConfig(workerEnv, { ...required, CDN_INVALIDATION_MODE: 'cloudfront' }),
      (err: unknown) =>
        err instanceof ConfigError && /^CLOUDFRONT_DISTRIBUTION_ID:/.test(err.problems[0] ?? ''),
    );
    const config = loadConfig(workerEnv, {
      ...required,
      CDN_INVALIDATION_MODE: 'cloudfront',
      CLOUDFRONT_DISTRIBUTION_ID: 'E1A2SI6ABUP8J5',
    });
    assert.equal(config.CDN_INVALIDATION_MODE, 'cloudfront');
    assert.throws(() => loadConfig(workerEnv, { ...required, CDN_INVALIDATION_MODE: 'purge' }));
  });
});
