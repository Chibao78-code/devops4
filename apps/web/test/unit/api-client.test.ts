import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { callApi, errorCode, requestIdOf, type ApiClientDeps } from '../../src/lib/api-client.ts';

interface Seen {
  url: string;
  init: RequestInit;
}

const urlOf = (input: string | URL | Request): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

function deps(
  respond: (seen: Seen) => Promise<Response> | Response,
  seen: Seen[] = [],
): ApiClientDeps {
  return {
    randomUUID: () => 'sent-0000-id',
    fetch: (input, init = {}) => {
      const call = { url: urlOf(input), init };
      seen.push(call);
      return Promise.resolve(respond(call));
    },
  };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

describe('callApi (BR-W05)', () => {
  it('sends a relative URL, a new x-request-id, no-store and the JSON body', async () => {
    const seen: Seen[] = [];
    const result = await callApi(
      { method: 'POST', path: '/api/orders', body: { a: 1 }, token: 't0k' },
      deps(() => json(201, { order_id: 'o' }, { 'x-request-id': 'sent-0000-id' }), seen),
    );
    assert.equal(seen[0]?.url, '/api/orders');
    const headers = seen[0]?.init.headers as Record<string, string>;
    assert.equal(headers['x-request-id'], 'sent-0000-id');
    assert.equal(headers['authorization'], 'Bearer t0k');
    assert.equal(headers['content-type'], 'application/json');
    assert.equal(seen[0]?.init.cache, 'no-store');
    assert.equal(seen[0]?.init.body, '{"a":1}');
    assert.ok(seen[0]?.init.signal instanceof AbortSignal);
    assert.deepEqual(result, {
      kind: 'response',
      status: 201,
      body: { order_id: 'o' },
      requestId: 'sent-0000-id',
    });
  });

  it('reads Retry-After and the request id of an error body', async () => {
    const result = await callApi(
      { path: '/api/orders' },
      deps(() =>
        json(429, { error: 'rate_limited', request_id: 'api-id' }, { 'retry-after': '42' }),
      ),
    );
    assert.equal(result.kind, 'response');
    if (result.kind === 'response') {
      assert.equal(result.retryAfterSeconds, 42);
      assert.equal(result.requestId, 'api-id');
      assert.equal(errorCode(result.body), 'rate_limited');
    }
  });

  it('keeps the request id it sent when no response came back', async () => {
    const network = await callApi(
      { path: '/api/x' },
      deps(() => Promise.reject(new TypeError('fetch failed'))),
    );
    assert.deepEqual(network, { kind: 'network_error', requestId: 'sent-0000-id' });
    const timeout = await callApi(
      { path: '/api/x' },
      deps(() => Promise.reject(new DOMException('timed out', 'TimeoutError'))),
    );
    assert.deepEqual(timeout, { kind: 'timeout', requestId: 'sent-0000-id' });
  });

  it('accepts a body that is not JSON, e.g. an HTML error page', async () => {
    const result = await callApi(
      { path: '/api/x' },
      deps(
        () =>
          new Response('<html>502</html>', {
            status: 502,
            headers: { 'x-request-id': 'caddy-id' },
          }),
      ),
    );
    assert.deepEqual(result, {
      kind: 'response',
      status: 502,
      body: undefined,
      requestId: 'caddy-id',
    });
  });
});

describe('requestIdOf (BR-W50)', () => {
  it('prefers the body, then the header, then the id sent', () => {
    assert.equal(requestIdOf({ request_id: 'body' }, 'header', 'sent'), 'body');
    assert.equal(requestIdOf({ request_id: '' }, 'header', 'sent'), 'header');
    assert.equal(requestIdOf(undefined, null, 'sent'), 'sent');
    assert.equal(requestIdOf(['x'], '', 'sent'), 'sent');
  });
});
