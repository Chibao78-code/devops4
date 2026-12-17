import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { runWithRequestContext } from '../src/context.ts';
import { instrumentedFetch } from '../src/http-client.ts';
import { closeServer, listen } from '../src/internal-server.ts';
import { seriesValue, testMetrics } from './helpers.ts';

const metrics = testMetrics();
const receivedIds: (string | undefined)[] = [];
const server = createServer((req, res) => {
  receivedIds.push(req.headers['x-request-id'] as string | undefined);
  if (req.url === '/slow') {
    setTimeout(() => res.end('late'), 300);
  } else if (req.url === '/fail') {
    res.writeHead(503).end('down');
  } else {
    res.end('{"ok":true}');
  }
});
let base = '';

before(async () => {
  base = `http://127.0.0.1:${(await listen(server, 0, '127.0.0.1')).port}`;
});
after(() => closeServer(server));

const call = { target: 'payment-mock', operation: 'create_session', timeoutMs: 100 };

describe('instrumentedFetch', () => {
  it('returns the body and records success', async () => {
    const res = await instrumentedFetch(metrics, call, `${base}/ok`);
    assert.equal(res.status, 200);
    assert.equal(res.body, '{"ok":true}');
    assert.equal(
      await seriesValue(metrics, 'flashmart_http_client_request_duration_seconds_count', {
        target: 'payment-mock',
        operation: 'create_session',
        outcome: 'success',
      }),
      1,
    );
  });

  it('records error for a non-2xx status without throwing', async () => {
    const res = await instrumentedFetch(metrics, call, `${base}/fail`);
    assert.equal(res.ok, false);
    assert.equal(
      await seriesValue(metrics, 'flashmart_http_client_request_duration_seconds_count', {
        outcome: 'error',
      }),
      1,
    );
  });

  it('throws and records timeout after the deadline', async () => {
    await assert.rejects(instrumentedFetch(metrics, call, `${base}/slow`), {
      name: 'TimeoutError',
    });
    assert.equal(
      await seriesValue(metrics, 'flashmart_http_client_request_duration_seconds_count', {
        outcome: 'timeout',
      }),
      1,
    );
  });

  it('forwards the current request_id', async () => {
    receivedIds.length = 0;
    await runWithRequestContext({ requestId: 'checkout-42' }, () =>
      instrumentedFetch(metrics, call, `${base}/ok`),
    );
    assert.deepEqual(receivedIds, ['checkout-42']);
  });
});
