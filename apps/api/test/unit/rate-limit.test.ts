import { createLogger, createMetrics } from '@flashmart/telemetry';
import type { Redis } from 'ioredis';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Pool } from 'pg';
import { createApiMetrics } from '../../src/metrics.ts';
import {
  rateLimitedError,
  rateLimitKey,
  RateLimits,
  retryAfterSeconds,
  type RateLimitConfig,
} from '../../src/rate-limit.ts';

type Reply = [Error | null, unknown];

/**
 * Redis INCR, EXPIRE NX and PTTL on a fake clock, inside MULTI like the real client: enough to check
 * the fixed window rules of BR-A22 without Redis. `fail` makes EXEC reject, as when Redis is down.
 */
function fakeRedis(clock: { now: number }, fail?: Error) {
  const keys = new Map<string, { count: number; expiresAt?: number }>();
  const live = (key: string) => {
    const entry = keys.get(key);
    if (entry?.expiresAt !== undefined && entry.expiresAt <= clock.now) keys.delete(key);
    return keys.get(key);
  };
  const commands: string[] = [];
  const redis = {
    multi() {
      const queued: (() => Reply)[] = [];
      const chain = {
        incr(key: string) {
          commands.push(`INCR ${key}`);
          queued.push(() => {
            const entry = live(key) ?? { count: 0 };
            entry.count += 1;
            keys.set(key, entry);
            return [null, entry.count];
          });
          return chain;
        },
        expire(key: string, seconds: number, mode: string) {
          commands.push(`EXPIRE ${key} ${seconds} ${mode}`);
          queued.push(() => {
            const entry = live(key);
            if (entry === undefined || (mode === 'NX' && entry.expiresAt !== undefined)) {
              return [null, 0];
            }
            entry.expiresAt = clock.now + seconds * 1_000;
            return [null, 1];
          });
          return chain;
        },
        pttl(key: string) {
          commands.push(`PTTL ${key}`);
          queued.push(() => {
            const entry = live(key);
            if (entry === undefined) return [null, -2];
            return [null, entry.expiresAt === undefined ? -1 : entry.expiresAt - clock.now];
          });
          return chain;
        },
        exec: () => (fail ? Promise.reject(fail) : Promise.resolve(queued.map((run) => run()))),
      };
      return chain;
    },
  } as unknown as Pick<Redis, 'multi'>;
  return { redis, commands, keys };
}

function setup(config: Partial<RateLimitConfig> = {}, fail?: Error) {
  const clock = { now: 1_800_000_000_000 };
  const fake = fakeRedis(clock, fail);
  const metrics = createMetrics({ version: 'test', commit: 'test', defaultMetrics: false });
  const apiMetrics = createApiMetrics(metrics.registry, {
    totalCount: 0,
    idleCount: 0,
    waitingCount: 0,
  } as Pool);
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({
    service: 'api',
    env: 'local',
    version: 'test',
    destination: {
      write: (line: string) => lines.push(JSON.parse(line) as Record<string, unknown>),
    },
  });
  const limits = new RateLimits({
    redis: fake.redis,
    metrics: apiMetrics,
    logger,
    config: { windowSeconds: 2, ordersPerCustomer: 3, ordersPerIp: 5, loginPerIp: 3, ...config },
  });
  const errors = async (limiter: string) => {
    const { values } = await metrics.registry
      .getSingleMetric('flashmart_ratelimit_errors_total')!
      .get();
    return values.find((value) => value.labels['limiter'] === limiter)?.value;
  };
  return { clock, limits, lines, errors, ...fake };
}

describe('retryAfterSeconds (BR-A25)', () => {
  it('rounds the remaining window up to whole seconds, at least 1', () => {
    assert.equal(retryAfterSeconds(1_999, 60), 2);
    assert.equal(retryAfterSeconds(2_000, 60), 2);
    assert.equal(retryAfterSeconds(2_001, 60), 3);
    assert.equal(retryAfterSeconds(1, 60), 1);
    assert.equal(retryAfterSeconds(-1, 60), 60, 'no TTL: at most one window');
  });

  it('builds the 429 body and the Retry-After header', () => {
    const error = rateLimitedError({ limit: 'customer', retryAfterSeconds: 42 });
    assert.equal(error.status, 429);
    assert.equal(error.code, 'rate_limited');
    assert.deepEqual(error.details, { limit: 'customer', retry_after_seconds: 42 });
    assert.deepEqual(error.headers, { 'retry-after': '42' });
  });
});

describe('fixed windows in one MULTI (BR-A22, BR-A23)', () => {
  it('sends INCR, EXPIRE NX and PTTL for both order keys in one block', async () => {
    const { limits, commands } = setup();
    assert.equal(await limits.checkOrder('C', '198.51.100.7'), undefined);
    assert.deepEqual(commands, [
      'INCR ratelimit:orders:C',
      'EXPIRE ratelimit:orders:C 2 NX',
      'PTTL ratelimit:orders:C',
      'INCR ratelimit:orders-ip:198.51.100.7',
      'EXPIRE ratelimit:orders-ip:198.51.100.7 2 NX',
      'PTTL ratelimit:orders-ip:198.51.100.7',
    ]);
    assert.equal(rateLimitKey.adminLoginIp('::1'), 'ratelimit:admin-login-ip:::1');
  });

  it('refuses the 4th order of a customer within the window, then opens a new window', async () => {
    const { clock, limits } = setup();
    for (let i = 1; i <= 3; i += 1) {
      assert.equal(await limits.checkOrder('C', '198.51.100.7'), undefined, `order ${i}`);
    }
    clock.now += 500;
    assert.deepEqual(await limits.checkOrder('C', '198.51.100.7'), {
      limit: 'customer',
      retryAfterSeconds: 2,
    });
    assert.equal(await limits.checkOrder('D', '198.51.100.7'), undefined, 'another customer');
    // The refused orders were counted, and the window did not move: it ends 2 s after the first order.
    clock.now += 1_499;
    assert.deepEqual(await limits.checkOrder('C', '198.51.100.7'), {
      limit: 'customer',
      retryAfterSeconds: 1,
    });
    clock.now += 1;
    assert.equal(await limits.checkOrder('C', '198.51.100.7'), undefined, 'new window');
  });

  it('refuses the 6th order of an IP whatever the customer, and says limit=ip', async () => {
    const { limits } = setup();
    for (let i = 1; i <= 5; i += 1) {
      assert.equal(await limits.checkOrder(`customer-${i}`, '198.51.100.7'), undefined);
    }
    assert.equal((await limits.checkOrder('customer-6', '198.51.100.7'))?.limit, 'ip');
    assert.equal(await limits.checkOrder('customer-7', '198.51.100.8'), undefined);
  });

  it('says limit=customer with the later window end when both limits are over', async () => {
    const { clock, limits } = setup({ ordersPerCustomer: 1, ordersPerIp: 1 });
    await limits.checkOrder('other', '198.51.100.7');
    clock.now += 1_200;
    await limits.checkOrder('C', '198.51.100.7');
    // ip window ends in 0.8 s, customer window in 2 s.
    assert.deepEqual(await limits.checkOrder('C', '198.51.100.7'), {
      limit: 'customer',
      retryAfterSeconds: 2,
    });
  });

  it('refuses the 4th login of an IP even before the body is known (BR-A24)', async () => {
    const { limits } = setup();
    for (let i = 1; i <= 3; i += 1) assert.equal(await limits.checkLogin('127.0.0.1'), undefined);
    assert.deepEqual(await limits.checkLogin('127.0.0.1'), { limit: 'ip', retryAfterSeconds: 2 });
    assert.equal(await limits.checkLogin('127.0.0.2'), undefined);
  });
});

describe('fail open (BR-A26)', () => {
  it('lets the request through when Redis fails, logs ratelimit.error and counts it', async () => {
    const { limits, lines, errors } = setup({}, new Error('Connection is closed.'));
    assert.equal(await errors('orders'), 0, 'series exists before the first error');
    assert.equal(await limits.checkOrder('C', '198.51.100.7'), undefined);
    assert.equal(await limits.checkLogin('127.0.0.1'), undefined);
    assert.equal(await errors('orders'), 1);
    assert.equal(await errors('admin_login'), 1);
    const logged = lines.filter((line) => line['event'] === 'ratelimit.error');
    assert.deepEqual(
      logged.map((line) => [line['level'], line['limiter']]),
      [
        ['warn', 'orders'],
        ['warn', 'admin_login'],
      ],
    );
    assert.doesNotMatch(JSON.stringify(lines), /198\.51\.100\.7|"C"/, 'no IP, no customer_ref');
  });

  it('treats an error reply inside the MULTI block as a Redis failure', async () => {
    const { limits, redis, errors } = setup();
    const multi = redis.multi.bind(redis);
    (redis as { multi: () => unknown }).multi = () => {
      const chain = multi();
      return Object.assign(chain, {
        exec: () => Promise.resolve([[new Error('WRONGTYPE'), null] as Reply]),
      });
    };
    assert.equal(await limits.checkOrder('C', '198.51.100.7'), undefined);
    assert.equal(await errors('orders'), 1);
  });
});
