import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Health } from '../src/health.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Health', () => {
  it('is ready when every check passes', async () => {
    const health = new Health({
      postgres: () => Promise.resolve(1),
      redis: () => Promise.resolve('PONG'),
    });
    assert.deepEqual(await health.readiness(), {
      ready: true,
      shuttingDown: false,
      checks: { postgres: 'ok', redis: 'ok' },
    });
  });

  it('reports the failing check', async () => {
    const health = new Health({
      postgres: () => Promise.resolve(1),
      redis: () => Promise.reject(new Error('connect ECONNREFUSED')),
    });
    const report = await health.readiness();
    assert.equal(report.ready, false);
    assert.equal(report.checks['redis'], 'error: connect ECONNREFUSED');
    assert.equal(report.checks['postgres'], 'ok');
  });

  it('fails a check slower than the timeout (500 ms by default)', async () => {
    const health = new Health({ postgres: () => sleep(200) }, 50);
    const started = Date.now();
    const report = await health.readiness();
    assert.equal(report.checks['postgres'], 'timeout');
    assert.ok(Date.now() - started < 190);
  });

  it('turns not ready once shutdown starts', async () => {
    const health = new Health();
    assert.equal((await health.readiness()).ready, true);
    health.startShutdown();
    assert.deepEqual(await health.readiness(), { ready: false, shuttingDown: true, checks: {} });
  });

  it('catches checks that throw synchronously', async () => {
    const health = new Health({
      broken: () => {
        throw new Error('sync');
      },
    });
    assert.equal((await health.readiness()).checks['broken'], 'error: sync');
  });
});
