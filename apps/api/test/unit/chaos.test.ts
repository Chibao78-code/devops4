import {
  Chaos,
  CACHEABLE_ERROR_CACHE_CONTROL,
  createLogger,
  createMetrics,
} from '@flashmart/telemetry';
import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { describe, it } from 'node:test';
import type { Redis } from 'ioredis';
import type { Pool, PoolClient } from 'pg';
import { API_FAULTS, ApiChaos } from '../../src/chaos.ts';

const TOKEN = 'chaos-fixture-'.repeat(2);
const MB = 1024 * 1024;

function setup(options: { enabled?: boolean; appEnv?: string } = {}) {
  const metrics = createMetrics({ version: 'test', commit: 'test', defaultMetrics: false });
  const logger = createLogger({ service: 'api', env: 'local', version: 'test', level: 'silent' });
  const chaos = new Chaos({
    faults: API_FAULTS,
    appEnv: options.appEnv ?? 'local',
    chaosEnabled: options.enabled ?? true,
    token: TOKEN,
    metrics,
    logger,
  });
  const released: number[] = [];
  let connects = 0;
  const pool = {
    connect: () => {
      connects += 1;
      const id = connects;
      return Promise.resolve({ release: () => released.push(id) } as unknown as PoolClient);
    },
  } as unknown as Pool;
  const apiChaos = new ApiChaos({ chaos, pool, logger });
  return { chaos, apiChaos, released, connects: () => connects };
}

/** Runs the middleware once on a fake response; returns the response. */
function request(apiChaos: ApiChaos): ServerResponse & { written?: string } {
  const headers = new Map<string, string>();
  const res = {
    statusCode: 200,
    setHeader: (name: string, value: string) => headers.set(name, value),
    writeHead(status: number) {
      res.written = `${status} ${headers.get('cache-control')}`;
      return res;
    },
    written: undefined as string | undefined,
  };
  let called = false;
  apiChaos.middleware()({} as never, res as never, () => {
    called = true;
  });
  assert.ok(called, 'next() is always called');
  headers.set('cache-control', 'no-store');
  return res as unknown as ServerResponse & { written?: string };
}

/** A Redis client whose sendCommand answers 'sent', with a command that records its rejection. */
function fakeRedis() {
  const redis = { sendCommand: () => Promise.resolve('sent') } as unknown as Redis;
  const send = () => {
    const command = {
      rejected: undefined as Error | undefined,
      reject(err: Error) {
        command.rejected = err;
      },
      promise: Promise.resolve('rejected'),
    };
    return { command, reply: redis.sendCommand(command as never) as Promise<string> };
  };
  return { redis, send };
}

describe('ApiChaos', () => {
  it('defines the five api switches of architecture.md section 8, all off by default', () => {
    const { chaos } = setup();
    assert.deepEqual(Object.keys(API_FAULTS).sort(), [
      'cache_errors',
      'db_conn_leak',
      'memory_leak_mb_per_min',
      'oversell',
      'redis_quota_after',
    ]);
    for (const name of Object.keys(API_FAULTS)) assert.equal(chaos.value(name), 0, name);
  });

  it('oversell follows its switch', () => {
    const { chaos, apiChaos } = setup();
    assert.equal(apiChaos.oversell(), false);
    chaos.update({ oversell: 1 });
    assert.equal(apiChaos.oversell(), true);
  });

  it('cache_errors rewrites Cache-Control of 5xx answers only while on', () => {
    const { chaos, apiChaos } = setup();
    const before = request(apiChaos);
    before.writeHead(500);
    assert.equal(before.written, '500 no-store');
    chaos.update({ cache_errors: 1 });
    const during = request(apiChaos);
    during.writeHead(503);
    assert.equal(during.written, `503 ${CACHEABLE_ERROR_CACHE_CONTROL}`);
    const ok = request(apiChaos);
    ok.writeHead(200);
    assert.equal(ok.written, '200 no-store');
  });

  it('db_conn_leak takes a connection per request and gives them back once off', async () => {
    const { chaos, apiChaos, released, connects } = setup();
    request(apiChaos);
    assert.equal(connects(), 0);
    chaos.update({ db_conn_leak: 1 });
    request(apiChaos);
    request(apiChaos);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(apiChaos.leakedConnections, 2);
    assert.deepEqual(released, []);
    chaos.update({ db_conn_leak: 0 });
    request(apiChaos);
    assert.deepEqual(released, [1, 2]);
    assert.equal(apiChaos.leakedConnections, 0);
  });

  it('memory_leak_mb_per_min keeps MB per minute and frees them once off', () => {
    const { chaos, apiChaos } = setup();
    assert.equal(apiChaos.leakMemory(60_000), 0);
    chaos.update({ memory_leak_mb_per_min: 6 });
    assert.equal(apiChaos.leakMemory(10_000), 1 * MB);
    assert.equal(apiChaos.leakMemory(10_000), 2 * MB);
    chaos.update({ memory_leak_mb_per_min: 0 });
    assert.equal(apiChaos.leakMemory(10_000), 0);
  });

  it('redis_quota_after lets N commands through, then rejects; a new value starts a new count', async () => {
    const { chaos, apiChaos } = setup();
    const { redis, send } = fakeRedis();
    apiChaos.wrapRedis(redis);
    assert.equal(await send().reply, 'sent');
    chaos.update({ redis_quota_after: 2 });
    assert.equal(await send().reply, 'sent');
    assert.equal(await send().reply, 'sent');
    const third = send();
    assert.equal(await third.reply, 'rejected');
    assert.match(third.command.rejected?.message ?? '', /^ERR max requests limit exceeded/);
    chaos.update({ redis_quota_after: 3 });
    assert.equal(await send().reply, 'sent');
    chaos.update({ redis_quota_after: 0 });
    for (let i = 0; i < 5; i += 1) assert.equal(await send().reply, 'sent');
  });

  for (const [label, options] of [
    ['CHAOS_ENABLED is false', { enabled: false }],
    ['APP_ENV is production', { enabled: true, appEnv: 'production' }],
  ] as const) {
    it(`every switch is inert when ${label}`, async () => {
      const { chaos, apiChaos, connects } = setup(options);
      assert.equal(apiChaos.enabled, false);
      const all = { cache_errors: 1, db_conn_leak: 1, memory_leak_mb_per_min: 100, oversell: 1 };
      assert.equal(chaos.update({ ...all, redis_quota_after: 1 }).ok, false);
      assert.equal(apiChaos.oversell(), false);
      const res = request(apiChaos);
      res.writeHead(500);
      assert.equal(res.written, '500 no-store');
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(connects(), 0);
      assert.equal(apiChaos.leakMemory(60_000), 0);
      const { redis, send } = fakeRedis();
      apiChaos.wrapRedis(redis);
      for (let i = 0; i < 3; i += 1) assert.equal(await send().reply, 'sent');
      apiChaos.startMemoryLeak(1);
      apiChaos.close();
    });
  }
});
