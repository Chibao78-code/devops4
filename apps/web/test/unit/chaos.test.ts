import {
  CACHEABLE_ERROR_CACHE_CONTROL,
  Chaos,
  createLogger,
  createMetrics,
} from '@flashmart/telemetry';
import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { describe, it } from 'node:test';
import { applyWebChaos, WEB_FAULTS } from '../../src/server/chaos.ts';

function chaos(chaosEnabled: boolean, appEnv = 'local'): Chaos {
  return new Chaos({
    faults: WEB_FAULTS,
    appEnv,
    chaosEnabled,
    token: 'chaos-fixture-'.repeat(2),
    metrics: createMetrics({ version: 'test', commit: 'test', defaultMetrics: false }),
    logger: createLogger({ service: 'web', env: 'local', version: 'test', level: 'silent' }),
  });
}

/** The Cache-Control a page answered with `status` ends up with, Next.js having set `policy`. */
function answer(instance: Chaos, status: number, policy = 'private, no-cache, no-store'): string {
  const headers = new Map<string, string>();
  let written = '';
  const res = {
    statusCode: status,
    setHeader: (name: string, value: string) => headers.set(name, value),
    writeHead: () => {
      written = headers.get('cache-control') ?? '';
      return res;
    },
  };
  applyWebChaos(instance, res as unknown as ServerResponse);
  res.setHeader('cache-control', policy);
  res.writeHead();
  return written;
}

describe('web chaos switch cache_errors', () => {
  it('makes 5xx pages cacheable while on, and only them', () => {
    const instance = chaos(true);
    assert.equal(answer(instance, 500), 'private, no-cache, no-store');
    assert.equal(instance.update({ cache_errors: 1 }).ok, true);
    assert.equal(answer(instance, 500), CACHEABLE_ERROR_CACHE_CONTROL);
    assert.equal(answer(instance, 200, 's-maxage=30'), 's-maxage=30');
    assert.equal(answer(instance, 404), 'private, no-cache, no-store');
  });

  it('is inert when CHAOS_ENABLED is false or APP_ENV is production', () => {
    for (const instance of [chaos(false), chaos(true, 'production')]) {
      assert.equal(instance.update({ cache_errors: 1 }).ok, false);
      assert.equal(answer(instance, 500), 'private, no-cache, no-store');
    }
  });
});
