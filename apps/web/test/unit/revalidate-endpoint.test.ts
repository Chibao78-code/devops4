import { closeServer, createInternalServer, Health, listen } from '@flashmart/telemetry';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createWebMetrics } from '../../src/server/metrics.ts';
import { revalidateEndpoint } from '../../src/server/revalidate-endpoint.ts';
import { memoryLogger, seriesValue, testMetrics } from './helpers.ts';

const TOKEN = 'unit-test-revalidate-token-0001';
const TAG = 'product:b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c';
const { logger, lines, text } = memoryLogger();
const metrics = testMetrics();
const webMetrics = createWebMetrics(metrics.registry);

interface Forwarded {
  url: string;
  headers: Record<string, string>;
  body: string;
}
const forwarded: Forwarded[] = [];
let answer: () => Promise<Response> = () => Promise.resolve(Response.json({ revalidated: [TAG] }));

const server = createInternalServer({
  metrics,
  health: new Health(),
  logger,
  routes: {
    '/internal/revalidate': revalidateEndpoint({
      token: TOKEN,
      logger,
      webMetrics,
      appUrl: () => 'http://127.0.0.1:3999',
      fetch: (input, init = {}) => {
        forwarded.push({
          url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
          headers: init.headers as Record<string, string>,
          body: typeof init.body === 'string' ? init.body : '',
        });
        return answer();
      },
    }),
  },
});
let base = '';

before(async () => {
  base = `http://127.0.0.1:${(await listen(server, 0, '127.0.0.1')).port}/internal/revalidate`;
});
after(() => closeServer(server));
beforeEach(() => {
  forwarded.length = 0;
  answer = () => Promise.resolve(Response.json({ revalidated: [TAG] }));
});

const post = (
  body: string,
  headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` },
) =>
  fetch(base, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
const count = (result: string) => seriesValue(metrics, 'flashmart_revalidations_total', { result });

describe('POST /internal/revalidate on the internal port (BR-W73, BR-W74)', () => {
  it('forwards a valid call to the Route Handler and returns its answer', async () => {
    const res = await post(JSON.stringify({ tags: [TAG] }), {
      authorization: `Bearer ${TOKEN}`,
      'x-request-id': 'worker-r1',
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), { revalidated: [TAG] });
    assert.equal(forwarded.length, 1);
    assert.equal(forwarded[0]?.url, 'http://127.0.0.1:3999/internal/revalidate');
    assert.equal(forwarded[0]?.headers['authorization'], `Bearer ${TOKEN}`);
    assert.equal(forwarded[0]?.headers['x-request-id'], 'worker-r1');
    assert.equal(forwarded[0]?.body, JSON.stringify({ tags: [TAG] }));
    const logged = lines().find((line) => line['event'] === 'cache.revalidated');
    assert.equal(logged?.['request_id'], 'worker-r1');
    assert.equal(logged?.['tags_count'], 1);
    assert.equal(await count('revalidated'), 1);
  });

  it('answers 405 for other methods, before looking at the token', async () => {
    const res = await fetch(base);
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'POST');
    await res.text();
  });

  it('answers 401 without the right token and never forwards', async () => {
    const before = await count('unauthorized');
    const variants: Record<string, string>[] = [
      {},
      { authorization: 'Bearer wrong' },
      { authorization: TOKEN },
    ];
    for (const headers of variants) {
      const res = await post(JSON.stringify({ tags: [TAG] }), headers);
      assert.equal(res.status, 401);
      assert.deepEqual(await res.json(), { error: 'unauthorized' });
    }
    assert.equal(forwarded.length, 0);
    assert.equal((await count('unauthorized')) - before, 3);
    assert.ok(
      lines().some(
        (line) =>
          line['event'] === 'cache.revalidate_rejected' && line['reason'] === 'unauthorized',
      ),
    );
  });

  it('answers 400 with problems for a bad body, a large one included', async () => {
    const before = await count('invalid');
    for (const body of ['{}', 'nope', JSON.stringify({ tags: [TAG], pad: 'x'.repeat(5 * 1024) })]) {
      const res = await post(body);
      assert.equal(res.status, 400);
      const parsed = (await res.json()) as { error: string; problems: string[] };
      assert.equal(parsed.error, 'invalid_request');
      assert.ok(parsed.problems.length > 0);
    }
    assert.equal(forwarded.length, 0);
    assert.equal((await count('invalid')) - before, 3);
  });

  it('answers 502 when the Route Handler fails, times out or is unreachable', async () => {
    const before = await count('failed');
    const failures: (() => Promise<Response>)[] = [
      () => Promise.resolve(new Response('error', { status: 500 })),
      () => Promise.resolve(new Response('not found', { status: 404 })),
      () =>
        Promise.reject(
          Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
        ),
      () => Promise.reject(new DOMException('timed out', 'TimeoutError')),
    ];
    for (const failure of failures) {
      answer = failure;
      const res = await post(JSON.stringify({ tags: [TAG] }));
      assert.equal(res.status, 502);
      assert.deepEqual(await res.json(), { error: 'revalidate_failed' });
    }
    assert.equal((await count('failed')) - before, 4);
    const codes = lines()
      .filter((line) => line['event'] === 'cache.revalidate_failed')
      .map((line) => line['error_code']);
    assert.deepEqual(codes, ['http_500', 'http_404', 'ECONNREFUSED', 'timeout']);
  });

  it('never writes the token to the log', () => {
    assert.ok(!text().includes(TOKEN));
  });
});
