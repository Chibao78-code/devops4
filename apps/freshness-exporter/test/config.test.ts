import { ConfigError, loadConfig } from '@flashmart/telemetry';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { freshnessEnv } from '../src/config.ts';

function problemsOf(env: Record<string, string>): string[] {
  try {
    loadConfig(freshnessEnv, env);
  } catch (err) {
    if (err instanceof ConfigError) return err.problems;
    throw err;
  }
  return [];
}

describe('freshness-exporter configuration', () => {
  it('defaults to port 9405, Caddy as the CDN and the api as the origin', () => {
    const config = loadConfig(freshnessEnv, {});
    assert.equal(config.INTERNAL_PORT, 9405);
    assert.equal(config.FRESHNESS_CDN_BASE_URL, 'http://127.0.0.1:8080');
    assert.equal(config.FRESHNESS_ORIGIN_BASE_URL, 'http://127.0.0.1:4000');
    assert.equal(config.FRESHNESS_INTERVAL_SECONDS, 30);
    assert.equal(config.FRESHNESS_TIMEOUT_MS, 5_000);
    assert.equal(config.FRESHNESS_PRODUCT_ID, undefined);
  });

  it('drops a trailing slash and lower-cases the product id', () => {
    const config = loadConfig(freshnessEnv, {
      FRESHNESS_CDN_BASE_URL: 'https://d111111abcdef8.cloudfront.net/',
      FRESHNESS_PRODUCT_ID: 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE',
    });
    assert.equal(config.FRESHNESS_CDN_BASE_URL, 'https://d111111abcdef8.cloudfront.net');
    assert.equal(config.FRESHNESS_PRODUCT_ID, 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
  });

  it('rejects other schemes, a bad id and a timeout as long as the interval', () => {
    assert.match(
      problemsOf({ FRESHNESS_CDN_BASE_URL: 'ftp://cdn' }).join(),
      /FRESHNESS_CDN_BASE_URL/,
    );
    assert.match(problemsOf({ FRESHNESS_PRODUCT_ID: '42' }).join(), /FRESHNESS_PRODUCT_ID/);
    assert.match(
      problemsOf({ FRESHNESS_INTERVAL_SECONDS: '2' }).join(),
      /FRESHNESS_INTERVAL_SECONDS/,
    );
    assert.deepEqual(
      problemsOf({ FRESHNESS_INTERVAL_SECONDS: '5', FRESHNESS_TIMEOUT_MS: '5000' }),
      ['FRESHNESS_TIMEOUT_MS: must be shorter than FRESHNESS_INTERVAL_SECONDS'],
    );
  });
});
