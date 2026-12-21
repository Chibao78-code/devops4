import { closeServer, currentRequestId, listen } from '@flashmart/telemetry';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { installRequestHook } from '../../src/server/request-hook.ts';
import { memoryLogger, seriesValue, testMetrics } from './helpers.ts';

const { logger, lines } = memoryLogger();
const metrics = testMetrics();
const seenIds: (string | undefined)[] = [];
const servers: Server[] = [];
const wrapped: string[] = [];

// Stands in for the Next.js server: it only answers, the hook does the rest.
const app = createServer((req, res) => {
  seenIds.push(currentRequestId());
  const status = req.url === '/boom' ? 503 : 200;
  res.writeHead(status, { 'content-type': 'text/plain' });
  res.end('ok');
});
const internal = createServer((_req, res) => {
  res.end('internal');
});
let appUrl = '';
let internalUrl = '';
let uninstall: () => void = () => undefined;

before(async () => {
  uninstall = installRequestHook({
    logger,
    metrics,
    isExcluded: (server) => server === internal,
    onServer: (server) => servers.push(server),
    around: (res, handle) => {
      wrapped.push(String(res.statusCode));
      return handle();
    },
  });
  appUrl = `http://127.0.0.1:${(await listen(app, 0, '127.0.0.1')).port}`;
  internalUrl = `http://127.0.0.1:${(await listen(internal, 0, '127.0.0.1')).port}`;
});

after(async () => {
  uninstall();
  await closeServer(app);
  await closeServer(internal);
});

const accessLines = () => lines().filter((line) => line['msg'] === 'request completed');

describe('installRequestHook (BR-W53)', () => {
  it('keeps a safe x-request-id, echoes it and runs the request in its context', async () => {
    const res = await fetch(`${appUrl}/products/b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c`, {
      headers: { 'x-request-id': 'hook-r1' },
    });
    await res.text();
    assert.equal(res.headers.get('x-request-id'), 'hook-r1');
    assert.equal(seenIds.at(-1), 'hook-r1');
    const line = accessLines().find((l) => l['request_id'] === 'hook-r1');
    assert.deepEqual((line?.['http'] as Record<string, unknown>)['route'], '/products/:id');
  });

  it('replaces an unsafe or missing x-request-id with a new UUID', async () => {
    const res = await fetch(`${appUrl}/`, { headers: { 'x-request-id': 'bad id with spaces' } });
    await res.text();
    assert.match(res.headers.get('x-request-id') ?? '', /^[0-9a-f-]{36}$/);
  });

  it('records the HTTP metrics with route templates and the status', async () => {
    await (await fetch(`${appUrl}/boom`)).text();
    assert.equal(
      await seriesValue(metrics, 'http_server_request_duration_seconds_count', {
        route: 'unmatched',
        status_code: '503',
      }),
      1,
    );
    assert.equal(accessLines().filter((l) => l['level'] === 'error').length, 1);
  });

  it('counts /_next/static/* without an access log line', async () => {
    const before = accessLines().length;
    await (await fetch(`${appUrl}/_next/static/chunks/a.js`)).text();
    assert.equal(accessLines().length, before);
    assert.equal(
      await seriesValue(metrics, 'http_server_request_duration_seconds_count', {
        route: '/_next/static/*',
      }),
      1,
    );
  });

  it('leaves the internal server alone and reports each app server once', async () => {
    const before = accessLines().length;
    const res = await fetch(`${internalUrl}/metrics`);
    assert.equal(await res.text(), 'internal');
    assert.equal(res.headers.get('x-request-id'), null);
    assert.equal(accessLines().length, before);
    assert.deepEqual(servers, [app]);
    assert.ok(wrapped.length >= 4, 'around() wraps every app request');
  });
});
