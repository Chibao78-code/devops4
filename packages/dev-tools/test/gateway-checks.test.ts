import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { posix } from 'node:path';
import { describe, it } from 'node:test';
import {
  caddyAnswerProblems,
  forwardedProblems,
  FORWARDED_PROBE_HEADERS,
  generatedIdProblems,
  MAX_BODY_BYTES,
  noSessionProblems,
  paymentPageProblems,
  privatePathProblems,
  runGatewayChecks,
  SAFE_REQUEST_ID,
  SPOOFED_IP,
  STUB_HEADER,
  type CheckResult,
  type GatewayRequest,
  type GatewayResponse,
  type SeenRequest,
} from '../src/gateway-checks.ts';

const HOST = '127.0.0.1:8080';

/** Ways a gateway can be wrong; each one must make at least one check fail. */
type Flaw =
  | 'strip-pay-prefix'
  | 'no-request-id'
  | 'keep-invalid-id'
  | 'internal-open'
  | 'health-open'
  | 'no-body-limit'
  | 'id-after-body-limit'
  | 'trust-forwarded-for'
  | 'leak-origin-header'
  | 'drop-query'
  | 'metrics-unnamed'
  | 'metrics-per-host'
  | 'metrics-on-gateway'
  | 'admin-open';

interface FakeOptions {
  flaws?: Flaw[];
  secret?: string;
  /** What the catch-all route reaches: the stub of check-gateway.ts, or a real web (HTML). */
  web?: 'stub' | 'html';
}

function respond(status: number, headers: IncomingHttpHeaders, body: string): GatewayResponse {
  return { status, headers, body };
}

/** Behaves like deploy/caddy/Caddyfile in front of api, payment-mock and web, unless told otherwise. */
function fakeGateway(options: FakeOptions = {}) {
  const flaws = new Set(options.flaws ?? []);
  const seen: SeenRequest[] = [];
  const caddyText = (status: number, body: string, id: string) =>
    respond(
      status,
      {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        'x-request-id': id,
      },
      body,
    );

  async function send(request: GatewayRequest): Promise<GatewayResponse> {
    await Promise.resolve();
    if (request.target === 'admin') {
      if (flaws.has('admin-open')) return respond(200, {}, '{}');
      throw Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' });
    }
    if (request.target === 'metrics') {
      if (request.path === '/healthz') return respond(200, {}, 'ok');
      if (request.path !== '/metrics') return respond(404, {}, '');
      const server = flaws.has('metrics-unnamed') ? 'srv0' : 'gateway';
      const host = flaws.has('metrics-per-host') ? ',host="evil.example"' : '';
      return respond(
        200,
        {},
        [
          `caddy_http_requests_total{handler="subroute",server="${server}"} 7`,
          `caddy_http_request_duration_seconds_count{code="200"${host},server="${server}"} 7`,
        ].join('\n'),
      );
    }

    const headers: IncomingHttpHeaders = { host: HOST };
    for (const [name, value] of Object.entries(request.headers ?? {})) {
      headers[name.toLowerCase()] = value;
    }
    // Caddy joins repeated headers with a comma before the matcher sees them.
    const incoming = headers['x-request-id'];
    const joined = Array.isArray(incoming) ? incoming.join(',') : incoming;
    let id = joined ?? '';
    if (flaws.has('keep-invalid-id')) {
      id = joined ?? randomUUID();
    } else if (!flaws.has('no-request-id') && !SAFE_REQUEST_ID.test(id)) {
      id = randomUUID();
    }

    if (options.secret !== undefined && headers['x-origin-verify'] !== options.secret) {
      return caddyText(403, 'Forbidden', id);
    }
    // Caddy's path matcher: decoded, slashes merged, dot segments resolved, case-insensitive.
    const [rawPath = '', query] = request.path.split('?');
    const clean = posix.normalize(decodeURIComponent(rawPath).replace(/\/+/g, '/'));
    const lower = clean.toLowerCase();
    const internal = lower === '/internal' || lower.startsWith('/internal/');
    const health = ['/metrics', '/healthz', '/readyz'].includes(lower);
    if (flaws.has('metrics-on-gateway') && lower === '/metrics') {
      return respond(200, {}, 'caddy_http_requests_total{server="gateway"} 1\n');
    }
    if ((internal && !flaws.has('internal-open')) || (health && !flaws.has('health-open'))) {
      return caddyText(404, 'Not Found', id);
    }
    if ((request.body ?? '').length > MAX_BODY_BYTES && !flaws.has('no-body-limit')) {
      // BUG-001: Caddy refused a too large Content-Length before it checked the request id.
      const shown = flaws.has('id-after-body-limit') ? (joined ?? '') : id;
      const page = lower.startsWith('/api/')
        ? {
            type: 'application/json',
            body: JSON.stringify({ error: 'payload_too_large', request_id: shown }),
          }
        : { type: 'text/html; charset=utf-8', body: `<p>Mã yêu cầu: ${shown}</p>` };
      return respond(
        413,
        { 'content-type': page.type, 'cache-control': 'no-store', 'x-request-id': shown },
        page.body,
      );
    }

    const upstream = { ...headers };
    if (!flaws.has('leak-origin-header')) delete upstream['x-origin-verify'];
    if (!flaws.has('no-request-id')) upstream['x-request-id'] = id;
    upstream['x-forwarded-for'] = flaws.has('trust-forwarded-for')
      ? `${String(headers['x-forwarded-for'] ?? '')}, 127.0.0.1`
      : '127.0.0.1';
    upstream['x-forwarded-proto'] = 'http';
    upstream['x-forwarded-host'] = HOST;

    let answer: GatewayResponse;
    if (lower.startsWith('/api/')) {
      answer =
        clean === '/api/public/products'
          ? respond(200, { 'content-type': 'application/json' }, '{"products":[]}')
          : respond(404, { 'content-type': 'application/json' }, '{"error":"not_found"}');
    } else if (lower.startsWith('/pay/')) {
      answer = paymentMock(request.method, flaws.has('strip-pay-prefix') ? clean.slice(4) : clean);
    } else {
      const url = flaws.has('drop-query') || query === undefined ? rawPath : `${rawPath}?${query}`;
      seen.push({ method: request.method, url, headers: upstream });
      answer =
        options.web === 'html'
          ? respond(200, { 'content-type': 'text/html; charset=utf-8' }, '<!doctype html>')
          : respond(200, { 'content-type': 'application/json', [STUB_HEADER]: 'web' }, '{}');
    }
    const responseHeaders: IncomingHttpHeaders = { ...answer.headers, via: '1.1 Caddy' };
    if (!flaws.has('no-request-id')) responseHeaders['x-request-id'] = id;
    return { ...answer, headers: responseHeaders };
  }

  return { send, seen: () => [...seen] };
}

function paymentMock(method: string, path: string): GatewayResponse {
  if (method === 'POST' && path === '/sessions') {
    return respond(
      201,
      { 'content-type': 'application/json' },
      '{"session_id":"s","pay_url":"/pay/s"}',
    );
  }
  if (/^\/pay\/[^/]+$/.test(path)) {
    return respond(
      404,
      { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store' },
      '<!doctype html>',
    );
  }
  return respond(
    404,
    { 'content-type': 'application/json', 'cache-control': 'private, no-store' },
    '{"error":"not_found","message":"no such route"}',
  );
}

async function run(fake: FakeOptions = {}, check: { stub?: boolean; secret?: string } = {}) {
  const gateway = fakeGateway({ web: 'stub', ...fake });
  return runGatewayChecks({
    send: gateway.send,
    gatewayHost: HOST,
    ...((check.stub ?? true) ? { stubSeen: gateway.seen } : {}),
    ...(check.secret === undefined ? {} : { originSecret: check.secret }),
    newMarker: () => `gateway-check-${randomUUID()}`,
  });
}

function failed(results: CheckResult[]): string[] {
  return results.filter((r) => r.problems.length > 0).map((r) => r.name);
}

const NOT_ROUTED = 'internal, health and metrics paths answer 404 from the gateway';
const FORWARDED = 'upstreams get forwarded headers, the request id and no origin secret';
const METRICS = 'metrics and health are on the metrics port only';
const BODY_LIMIT = 'a body above 64 KiB gets 413 with a checked request id, JSON under /api/*';

describe('runGatewayChecks', () => {
  it('passes against a gateway that behaves like the Caddyfile, with the stub web', async () => {
    const results = await run();
    assert.deepEqual(failed(results), [], JSON.stringify(results, null, 2));
    assert.ok(results.some((r) => r.name === FORWARDED));
  });

  it('passes with a real web that answers HTML, and skips the upstream header check', async () => {
    const results = await run({ web: 'html' }, { stub: false });
    assert.deepEqual(failed(results), [], JSON.stringify(results, null, 2));
    assert.ok(!results.some((r) => r.name === FORWARDED));
  });

  // One flaw at a time, and the checks that must catch it.
  const cases: [Flaw, string[]][] = [
    [
      'strip-pay-prefix',
      [
        '/pay/* goes to payment-mock with the /pay prefix',
        'POST /pay/sessions never reaches POST /sessions (I-12)',
      ],
    ],
    ['keep-invalid-id', ['an invalid or repeated request id is replaced', BODY_LIMIT]],
    ['internal-open', [NOT_ROUTED]],
    ['health-open', [NOT_ROUTED]],
    ['no-body-limit', [BODY_LIMIT]],
    ['id-after-body-limit', [BODY_LIMIT]],
    ['trust-forwarded-for', [FORWARDED]],
    ['leak-origin-header', [FORWARDED]],
    ['drop-query', [FORWARDED]],
    ['metrics-unnamed', [METRICS]],
    ['metrics-per-host', [METRICS]],
    ['metrics-on-gateway', [NOT_ROUTED, METRICS]],
    ['admin-open', ['the admin API does not answer']],
  ];
  for (const [flaw, expected] of cases) {
    it(`fails exactly the right checks when the gateway has the flaw ${flaw}`, async () => {
      assert.deepEqual(failed(await run({ flaws: [flaw] })), expected);
    });
  }

  it('fails when the gateway does not generate request ids', async () => {
    const names = failed(await run({ flaws: ['no-request-id'] }));
    assert.ok(names.includes('a missing request id is generated'), names.join('; '));
  });

  it('checks the 403 cases when the gateway has an origin secret', async () => {
    const results = await run({ secret: 's3cret-for-test' }, { secret: 's3cret-for-test' });
    assert.deepEqual(failed(results), [], JSON.stringify(results, null, 2));
    assert.ok(
      results.some((r) => r.name.startsWith('a missing or wrong X-Origin-Verify gets 403')),
    );
  });

  it('explains the 403 when the gateway has a secret the check does not know', async () => {
    const results = await run({ secret: 's3cret-for-test' });
    const api = results.find((r) => r.name === '/api/* goes to the api');
    assert.match(api?.problems[0] ?? '', /export ORIGIN_VERIFY_SECRET/);
  });

  it('never puts the origin secret into a message', async () => {
    const results = await run({ secret: 'the-gateway-secret' }, { secret: 's3cret-for-test' });
    assert.ok(failed(results).length > 0);
    assert.ok(!JSON.stringify(results).includes('s3cret-for-test'));
  });
});

describe('response judges', () => {
  const json = (status: number, body: unknown, headers: IncomingHttpHeaders = {}) => ({
    status,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

  it('generatedIdProblems wants a UUID that is not the invalid one sent', () => {
    const id = randomUUID();
    assert.deepEqual(generatedIdProblems(json(200, {}, { 'x-request-id': id })), []);
    assert.deepEqual(generatedIdProblems(json(200, {}, { 'x-request-id': 'abc' }), 'abc'), [
      'the invalid incoming x-request-id was kept',
    ]);
    assert.deepEqual(generatedIdProblems(json(200, {})), ['the response has no x-request-id']);
  });

  it('noSessionProblems flags a created session only', () => {
    assert.equal(noSessionProblems(json(201, { session_id: 'x' })).length, 1);
    assert.deepEqual(noSessionProblems(json(404, { error: 'not_found' })), []);
    assert.deepEqual(noSessionProblems(json(200, { stub: 'web' })), []);
  });

  it('paymentPageProblems tells the HTML page from the JSON 404 of other paths', () => {
    const page = respond(
      404,
      { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store' },
      '<!doctype html>',
    );
    assert.deepEqual(paymentPageProblems(page), []);
    const jsonNotFound = json(
      404,
      { error: 'not_found' },
      { 'cache-control': 'private, no-store' },
    );
    assert.match(paymentPageProblems(jsonNotFound)[0] ?? '', /was \/pay stripped/);
  });

  it('caddyAnswerProblems checks each kind of answer the gateway makes', () => {
    const id = randomUUID();
    const base = { 'cache-control': 'no-store', 'x-request-id': id };
    const text = respond(
      404,
      { ...base, 'content-type': 'text/plain; charset=utf-8' },
      'Not Found',
    );
    assert.deepEqual(
      caddyAnswerProblems(text, { status: 404, kind: 'text', expected: 'Not Found' }),
      [],
    );
    assert.equal(
      caddyAnswerProblems(text, {
        status: 404,
        kind: 'text',
        expected: 'Not Found',
        requestId: 'x',
      }).length,
      1,
    );
    const apiError = json(502, { error: 'bad_gateway', request_id: id }, base);
    assert.deepEqual(
      caddyAnswerProblems(apiError, { status: 502, kind: 'json', expected: 'bad_gateway' }),
      [],
    );
    const page = respond(502, { ...base, 'content-type': 'text/html' }, `<p>Mã yêu cầu: ${id}</p>`);
    assert.deepEqual(caddyAnswerProblems(page, { status: 502, kind: 'html' }), []);
    const proxied = { ...text, headers: { ...text.headers, via: '1.1 Caddy' } };
    assert.equal(
      caddyAnswerProblems(proxied, { status: 404, kind: 'text', expected: 'Not Found' }).length,
      1,
    );
  });

  it('privatePathProblems rejects metrics, health or chaos data', () => {
    const proxied = { via: '1.1 Caddy' };
    assert.deepEqual(privatePathProblems(json(404, { error: 'not_found' }, proxied)), []);
    assert.equal(privatePathProblems(json(404, { status: 'ok', checks: {} }, proxied)).length, 1);
    assert.equal(privatePathProblems(json(200, { faults: {} }, proxied)).length, 2);
  });

  it('forwardedProblems reports each header an upstream must or must not get', () => {
    const good: SeenRequest = {
      method: 'GET',
      url: '/x?z=1',
      headers: {
        host: HOST,
        'x-forwarded-for': '127.0.0.1',
        'x-forwarded-proto': 'http',
        'x-forwarded-host': HOST,
        'x-request-id': 'r1',
        'cloudfront-viewer-address': FORWARDED_PROBE_HEADERS['cloudfront-viewer-address'],
        authorization: FORWARDED_PROBE_HEADERS.authorization,
        cookie: FORWARDED_PROBE_HEADERS.cookie,
      },
    };
    const expected = { requestId: 'r1', host: HOST, url: '/x?z=1' };
    assert.deepEqual(forwardedProblems(good, expected), []);
    const bad: SeenRequest = {
      ...good,
      headers: {
        ...good.headers,
        'x-forwarded-for': `${SPOOFED_IP}, 127.0.0.1`,
        'x-origin-verify': 'leaked',
      },
    };
    // Two addresses, the spoofed one kept, the secret leaked.
    assert.equal(forwardedProblems(bad, expected).length, 3);
    assert.deepEqual(forwardedProblems(undefined, expected), [
      'the stub web upstream did not receive the request',
    ]);
  });
});
