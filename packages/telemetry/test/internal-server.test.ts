import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Chaos } from '../src/chaos.ts';
import { Health } from '../src/health.ts';
import { closeServer, createInternalServer, listen } from '../src/internal-server.ts';
import { memoryLogger, testMetrics } from './helpers.ts';

const TOKEN = 'internal-chaos-token';
const metrics = testMetrics();
const { logger } = memoryLogger();
let redisUp = true;
const health = new Health({
  redis: () => (redisUp ? Promise.resolve() : Promise.reject(new Error('redis down'))),
});
const chaos = new Chaos({
  faults: { payment_latency_ms: { description: 'latency', off: 0, min: 0, max: 60_000 } },
  appEnv: 'local',
  chaosEnabled: true,
  token: TOKEN,
  metrics,
  logger,
});
const server = createInternalServer({
  metrics,
  health,
  logger,
  chaos,
  routes: {
    '/internal/extra': (req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ method: req.method }));
      return Promise.resolve();
    },
  },
});
const disabledServer = createInternalServer({
  metrics,
  health,
  logger,
  chaos: new Chaos({
    faults: {},
    appEnv: 'local',
    chaosEnabled: false,
    token: undefined,
    metrics,
    logger,
  }),
});
let base = '';
let disabledBase = '';

before(async () => {
  base = `http://127.0.0.1:${(await listen(server, 0, '127.0.0.1')).port}`;
  disabledBase = `http://127.0.0.1:${(await listen(disabledServer, 0, '127.0.0.1')).port}`;
});
after(async () => {
  await closeServer(server);
  await closeServer(disabledServer);
});

const auth = { authorization: `Bearer ${TOKEN}` };

describe('internal server', () => {
  it('serves /metrics in the Prometheus text format', async () => {
    const res = await fetch(`${base}/metrics`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /^text\/plain; version=0\.0\.4/);
    assert.match(await res.text(), /flashmart_build_info\{version="1.2.3",commit="abc1234"\} 1/);
  });

  it('answers /healthz while the process runs', async () => {
    const res = await fetch(`${base}/healthz`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
  });

  it('answers /readyz with 200 or 503 from the checks', async () => {
    redisUp = true;
    assert.equal((await fetch(`${base}/readyz`)).status, 200);
    redisUp = false;
    const res = await fetch(`${base}/readyz`);
    assert.equal(res.status, 503);
    const body = (await res.json()) as { checks: Record<string, string> };
    assert.equal(body.checks['redis'], 'error: redis down');
    redisUp = true;
  });

  it('protects /internal/chaos with the token', async () => {
    assert.equal((await fetch(`${base}/internal/chaos`)).status, 401);
    assert.equal(
      (await fetch(`${base}/internal/chaos`, { headers: { authorization: 'Bearer wrong' } }))
        .status,
      401,
    );
    assert.equal((await fetch(`${base}/internal/chaos`, { headers: auth })).status, 200);
  });

  it('changes and resets faults through /internal/chaos', async () => {
    const put = await fetch(`${base}/internal/chaos`, {
      method: 'PUT',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ payment_latency_ms: 8000 }),
    });
    assert.equal(put.status, 200);
    assert.equal(chaos.value('payment_latency_ms'), 8000);

    const bad = await fetch(`${base}/internal/chaos`, {
      method: 'PUT',
      headers: auth,
      body: JSON.stringify({ payment_latency_ms: -1 }),
    });
    assert.equal(bad.status, 400);
    const notJson = await fetch(`${base}/internal/chaos`, {
      method: 'PUT',
      headers: auth,
      body: '{',
    });
    assert.equal(notJson.status, 400);

    const reset = await fetch(`${base}/internal/chaos`, { method: 'DELETE', headers: auth });
    assert.equal(reset.status, 200);
    assert.equal(chaos.value('payment_latency_ms'), 0);
  });

  it('hides /internal/chaos when chaos is disabled', async () => {
    assert.equal((await fetch(`${disabledBase}/internal/chaos`, { headers: auth })).status, 404);
  });

  it('passes every method of an extra route to its handler', async () => {
    const post = await fetch(`${base}/internal/extra`, { method: 'POST', body: '{}' });
    assert.equal(post.status, 200);
    assert.deepEqual(await post.json(), { method: 'POST' });
    assert.deepEqual(await (await fetch(`${base}/internal/extra?x=1`)).json(), { method: 'GET' });
  });

  it('keeps 404 for paths that are not extra routes', async () => {
    assert.equal((await fetch(`${base}/internal/extra/more`)).status, 404);
    assert.equal((await fetch(`${base}/toString`)).status, 404);
    assert.equal((await fetch(`${disabledBase}/internal/extra`)).status, 404);
  });

  it('answers 404 for other paths', async () => {
    assert.equal((await fetch(`${base}/`)).status, 404);
  });
});
