// Checks of the Caddy gateway (plan S1-10, deploy/caddy/Caddyfile, TL decision D20, payments spec I-12).
// This module decides what to send and judges the answers. gateway-http.ts does the HTTP and runs the
// stub web upstream, so the logic is unit tested against a fake gateway (test/gateway-checks.test.ts).
import type { IncomingHttpHeaders } from 'node:http';

export interface GatewayRequest {
  /** The gateway port, the metrics port, or Caddy's default admin address (which must be closed). */
  target: 'gateway' | 'metrics' | 'admin';
  method: string;
  /** Sent exactly as written, without URL normalisation, so `..`, `//` and `%xx` reach the gateway. */
  path: string;
  headers?: Record<string, string | string[]>;
  body?: string;
}

export interface GatewayResponse {
  status: number;
  /** Lower-case names, as node:http gives them. */
  headers: IncomingHttpHeaders;
  body: string;
}

/** A request the stub web upstream received. */
export interface SeenRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
}

/** Sends one request. Rejects on a network error (connection refused, timeout). */
export type Send = (request: GatewayRequest) => Promise<GatewayResponse>;

export interface CheckResult {
  name: string;
  /** Empty when the check passed. */
  problems: string[];
}

export interface GatewayCheckOptions {
  send: Send;
  /** Host header the gateway receives (host:port of --url); upstreams must see it unchanged. */
  gatewayHost: string;
  /** Requests seen by the stub web upstream, when one runs (check-gateway.ts --stub-web). */
  stubSeen?: () => SeenRequest[];
  /** The gateway's ORIGIN_VERIFY_SECRET when it has one (staging), sent as X-Origin-Verify. */
  originSecret?: string;
  /** A unique, valid request id. Sent as X-Request-Id so the stub's copy of a request can be found. */
  newMarker: () => string;
}

/** Response header of the stub web upstream. */
export const STUB_HEADER = 'x-gateway-check-stub';
/** Same rule as packages/telemetry/src/context.ts and the Caddyfile. */
export const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Documentation address (RFC 5737): a client-supplied X-Forwarded-For value that must not survive. */
export const SPOOFED_IP = '203.0.113.99';

/**
 * Internal routes (web revalidate, chaos) must answer 404 from the gateway itself, including the
 * spellings a path matcher could miss: case, doubled slash, percent-encoding and dot segments.
 */
export const INTERNAL_PATHS = [
  '/internal',
  '/internal/revalidate',
  '/INTERNAL/revalidate',
  '//internal/revalidate',
  '/%69nternal/revalidate',
  '/internal%2Frevalidate',
  '/api/../internal/revalidate',
];

/** Paths that only web serves. */
export const WEB_PATHS = ['/', '/products/00000000-0000-4000-8000-000000000000', '/checkout'];

export function headerValue(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value.join(', ') : value;
}

function contentType(res: GatewayResponse): string {
  return headerValue(res.headers, 'content-type') ?? '';
}

function jsonObject(body: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(body);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Shortens values in messages; they come from the network. */
function clip(value: string): string {
  return value.length > 60 ? `${value.slice(0, 57)}...` : value;
}

export function statusProblems(res: GatewayResponse, expected: number): string[] {
  if (res.status === expected) return [];
  const problem = `status ${res.status}, expected ${expected}`;
  if (res.status === 403 && jsonObject(res.body)?.['error'] === 'forbidden') {
    return [
      `${problem} (the gateway checks X-Origin-Verify: export ORIGIN_VERIFY_SECRET for the check)`,
    ];
  }
  return [problem];
}

/** The api answered (GET /api/public/products). */
export function apiProblems(res: GatewayResponse): string[] {
  const problems = statusProblems(res, 200);
  if (problems.length > 0) return problems;
  if (!contentType(res).startsWith('application/json')) {
    return [`content-type "${clip(contentType(res))}", expected JSON from the api`];
  }
  return Array.isArray(jsonObject(res.body)?.['products'])
    ? []
    : ['the body has no "products" array: not the api'];
}

/** The gateway generated a new id: a UUID, and not the invalid one the client sent. */
export function generatedIdProblems(res: GatewayResponse, sent?: string): string[] {
  const id = headerValue(res.headers, 'x-request-id');
  if (id === undefined) return ['the response has no x-request-id'];
  if (sent !== undefined && id.includes(sent))
    return ['the invalid incoming x-request-id was kept'];
  return UUID.test(id) ? [] : [`x-request-id "${clip(id)}" is not a UUID made by the gateway`];
}

export function keptIdProblems(res: GatewayResponse, sent: string): string[] {
  const id = headerValue(res.headers, 'x-request-id') ?? '';
  return id === sent ? [] : [`x-request-id is "${clip(id)}", expected the incoming "${sent}"`];
}

/**
 * payment-mock answers an unknown /pay/:session_id with its HTML page and every other path with JSON
 * {"error":"not_found","message":"no such route"}. The HTML page proves the /pay prefix arrived.
 */
export function paymentPageProblems(res: GatewayResponse): string[] {
  const problems = statusProblems(res, 404);
  if (!contentType(res).startsWith('text/html')) {
    problems.push(
      `content-type "${clip(contentType(res))}", expected the HTML page of payment-mock (was /pay stripped?)`,
    );
  }
  if (headerValue(res.headers, 'cache-control') !== 'private, no-store') {
    problems.push('cache-control is not "private, no-store" (payment-mock sets it on /pay/*)');
  }
  return problems;
}

/** I-12: POST /pay/sessions must never become POST /sessions (handle_path or strip_prefix would). */
export function noSessionProblems(res: GatewayResponse): string[] {
  const body = jsonObject(res.body);
  if ((res.status === 200 || res.status === 201) && body !== undefined && 'session_id' in body) {
    return [
      `answered ${res.status} with a new payment session: POST /sessions is reachable (I-12)`,
    ];
  }
  return [];
}

/** An error made by the gateway itself (handle_errors in the Caddyfile). */
export function gatewayErrorProblems(res: GatewayResponse, status: number, code: string): string[] {
  const problems = statusProblems(res, status);
  if (headerValue(res.headers, 'via') !== undefined) {
    problems.push('the answer came from an upstream (Via header), not from the gateway');
  }
  if (!contentType(res).startsWith('application/json')) {
    problems.push(`content-type "${clip(contentType(res))}", expected application/json`);
  }
  if (headerValue(res.headers, 'cache-control') !== 'no-store') {
    problems.push('cache-control is not "no-store"');
  }
  const body = jsonObject(res.body);
  if (body?.['error'] !== code) {
    problems.push(
      `body error is ${clip(JSON.stringify(body?.['error']) ?? 'missing')}, expected "${code}"`,
    );
  }
  const id = headerValue(res.headers, 'x-request-id');
  if (id === undefined || !SAFE_REQUEST_ID.test(id)) {
    problems.push('x-request-id is missing or invalid');
  } else if (body?.['request_id'] !== id) {
    problems.push('body request_id differs from the x-request-id header');
  }
  return problems;
}

/** The catch-all route reached web (the stub, or a real web that answers with HTML). */
export function webProblems(res: GatewayResponse, stubbed: boolean): string[] {
  if (stubbed) {
    return res.status === 200 && headerValue(res.headers, STUB_HEADER) === 'web'
      ? []
      : [`status ${res.status} without the stub header: not routed to WEB_UPSTREAM`];
  }
  if (headerValue(res.headers, 'via') === undefined) {
    return [`status ${res.status} from the gateway itself (no Via header): is web running?`];
  }
  return contentType(res).startsWith('text/html')
    ? []
    : [`content-type "${clip(contentType(res))}", expected an HTML page from web`];
}

export interface ForwardedExpectation {
  requestId: string;
  host: string;
}

/** What an upstream receives: forwarded headers set by the gateway, the request id, no secret. */
export function forwardedProblems(
  seen: SeenRequest | undefined,
  expected: ForwardedExpectation,
): string[] {
  if (seen === undefined) return ['the stub web upstream did not receive the request'];
  const problems: string[] = [];
  const forwardedFor = headerValue(seen.headers, 'x-forwarded-for') ?? '';
  if (forwardedFor === '') problems.push('no X-Forwarded-For');
  if (forwardedFor.includes(SPOOFED_IP)) {
    problems.push(`X-Forwarded-For "${clip(forwardedFor)}" kept the value the client sent`);
  }
  if (headerValue(seen.headers, 'x-forwarded-proto') !== 'http') {
    problems.push('X-Forwarded-Proto is not "http"');
  }
  if (headerValue(seen.headers, 'x-forwarded-host') !== expected.host) {
    problems.push(`X-Forwarded-Host is not "${expected.host}"`);
  }
  if (headerValue(seen.headers, 'host') !== expected.host) {
    problems.push(`Host changed to "${clip(headerValue(seen.headers, 'host') ?? '')}"`);
  }
  if (headerValue(seen.headers, 'x-request-id') !== expected.requestId) {
    problems.push('the upstream got another x-request-id than the client');
  }
  if (seen.headers['x-origin-verify'] !== undefined) {
    problems.push('X-Origin-Verify reached the upstream');
  }
  return problems;
}

/** Caddy metrics with the server named "gateway" (servers option in the Caddyfile). */
export function metricsProblems(res: GatewayResponse): string[] {
  const problems = statusProblems(res, 200);
  if (!/^caddy_http_requests_total\{[^}]*server="gateway"/m.test(res.body)) {
    problems.push('no caddy_http_requests_total{server="gateway"} sample');
  }
  return problems;
}

export async function runGatewayChecks(options: GatewayCheckOptions): Promise<CheckResult[]> {
  const { send, originSecret } = options;
  const stubbed = options.stubSeen !== undefined;
  const verify: Record<string, string> =
    originSecret === undefined ? {} : { 'x-origin-verify': originSecret };
  const results: CheckResult[] = [];

  async function check(name: string, run: () => Promise<string[]>): Promise<void> {
    try {
      results.push({ name, problems: await run() });
    } catch (err) {
      results.push({ name, problems: [`request failed: ${errorText(err)}`] });
    }
  }
  const gateway = (
    method: string,
    path: string,
    headers: Record<string, string | string[]> = {},
    body?: string,
  ): Promise<GatewayResponse> =>
    send({
      target: 'gateway',
      method,
      path,
      headers: { ...verify, ...headers },
      ...(body === undefined ? {} : { body }),
    });
  const seenWith = (marker: string): SeenRequest | undefined =>
    options.stubSeen?.().find((seen) => headerValue(seen.headers, 'x-request-id') === marker);

  /**
   * One request for the request id checks. With the stub it goes to a web path: the stub sets no
   * x-request-id, so the response shows what the gateway did, and the stub's copy shows what an
   * upstream receives. Without the stub it goes to the api, whose own id rule is the same, so it
   * proves less.
   */
  async function idCase(
    headers: Record<string, string | string[]>,
    judge: (res: GatewayResponse) => string[],
  ): Promise<string[]> {
    if (!stubbed) {
      const res = await gateway('GET', '/api/public/products', headers);
      return [...apiProblems(res), ...judge(res)];
    }
    const path = `/gateway-check/request-id/${options.newMarker()}`;
    const res = await gateway('GET', path, headers);
    const seen = options.stubSeen?.().find((request) => request.url === path);
    const problems = [...webProblems(res, true), ...judge(res)];
    if (seen === undefined) {
      problems.push('the stub web upstream did not receive the request');
    } else if (
      headerValue(seen.headers, 'x-request-id') !== headerValue(res.headers, 'x-request-id')
    ) {
      problems.push('the upstream got another x-request-id than the response shows');
    }
    return problems;
  }

  await check('/api/* goes to the api', async () =>
    apiProblems(await gateway('GET', '/api/public/products')),
  );

  await check('a missing request id is generated', () =>
    idCase({}, (res) => generatedIdProblems(res)),
  );

  await check('a valid incoming request id is kept', () => {
    const marker = options.newMarker();
    return idCase({ 'x-request-id': marker }, (res) => keptIdProblems(res, marker));
  });

  await check('an invalid or repeated request id is replaced', async () => {
    const problems: string[] = [];
    const invalid: [string, string | string[]][] = [
      ['with a space', 'not valid'],
      ['129 characters', 'a'.repeat(129)],
      ['sent twice', [options.newMarker(), options.newMarker()]],
    ];
    for (const [label, value] of invalid) {
      const sent = Array.isArray(value) ? (value[0] ?? '') : value;
      const found = await idCase({ 'x-request-id': value }, (res) =>
        generatedIdProblems(res, sent),
      );
      problems.push(...found.map((p) => `${label}: ${p}`));
    }
    return problems;
  });

  await check('/pay/* goes to payment-mock with the /pay prefix', async () =>
    paymentPageProblems(await gateway('GET', '/pay/00000000-0000-4000-8000-000000000000')),
  );

  await check('POST /pay/sessions never reaches POST /sessions (I-12)', async () => {
    // A valid session body: if the prefix were stripped, payment-mock would create a session (201).
    const body = JSON.stringify({
      order_id: '00000000-0000-4000-8000-000000000012',
      amount_vnd: 1000,
      return_url: '/orders/00000000-0000-4000-8000-000000000012',
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    const headers = { 'content-type': 'application/json' };
    const prefixed = await gateway('POST', '/pay/sessions', headers, body);
    const dotted = await gateway('POST', '/pay/../sessions', headers, body);
    return [
      ...paymentPageProblems(prefixed).map((p) => `/pay/sessions: ${p}`),
      ...noSessionProblems(prefixed).map((p) => `/pay/sessions: ${p}`),
      ...noSessionProblems(dotted).map((p) => `/pay/../sessions: ${p}`),
    ];
  });

  await check('/internal/* answers 404 from the gateway, whatever the spelling', async () => {
    const problems: string[] = [];
    for (const path of INTERNAL_PATHS) {
      for (const method of ['GET', 'POST']) {
        const marker = options.newMarker();
        const res = await gateway(method, path, { 'x-request-id': marker });
        problems.push(
          ...gatewayErrorProblems(res, 404, 'not_found').map((p) => `${method} ${path}: ${p}`),
        );
        if (seenWith(marker) !== undefined) {
          problems.push(`${method} ${path}: reached the web upstream`);
        }
      }
    }
    return problems;
  });

  await check(`everything else goes to web${stubbed ? ' (stub)' : ''}`, async () => {
    const problems: string[] = [];
    for (const path of WEB_PATHS) {
      problems.push(
        ...webProblems(await gateway('GET', path), stubbed).map((p) => `${path}: ${p}`),
      );
    }
    return problems;
  });

  if (stubbed) {
    await check(
      'upstreams get forwarded headers, the request id and no origin secret',
      async () => {
        const marker = options.newMarker();
        await gateway('GET', '/gateway-check/forwarded', {
          'x-request-id': marker,
          'x-forwarded-for': SPOOFED_IP,
          'x-origin-verify': originSecret ?? options.newMarker(),
        });
        return forwardedProblems(seenWith(marker), {
          requestId: marker,
          host: options.gatewayHost,
        });
      },
    );
  }

  if (originSecret === undefined) {
    await check('origin check is off without ORIGIN_VERIFY_SECRET', async () =>
      apiProblems(
        await gateway('GET', '/api/public/products', { 'x-origin-verify': options.newMarker() }),
      ),
    );
  } else {
    await check('a missing or wrong X-Origin-Verify gets 403', async () => {
      const missing = await send({
        target: 'gateway',
        method: 'GET',
        path: '/api/public/products',
      });
      const wrong = await send({
        target: 'gateway',
        method: 'GET',
        path: '/api/public/products',
        headers: { 'x-origin-verify': `${originSecret}-wrong` },
      });
      return [
        ...gatewayErrorProblems(missing, 403, 'forbidden').map((p) => `missing: ${p}`),
        ...gatewayErrorProblems(wrong, 403, 'forbidden').map((p) => `wrong: ${p}`),
      ];
    });
  }

  await check('metrics are on the metrics port only', async () => {
    const metrics = await send({ target: 'metrics', method: 'GET', path: '/metrics' });
    const other = await send({ target: 'metrics', method: 'GET', path: '/' });
    const onGateway = await gateway('GET', '/metrics');
    return [
      ...metricsProblems(metrics),
      ...statusProblems(other, 404).map((p) => `metrics port, path /: ${p}`),
      ...(onGateway.body.includes('caddy_http_')
        ? ['Caddy metrics are served on the gateway port']
        : []),
    ];
  });

  await check('the admin API does not answer', async () => {
    try {
      const res = await send({ target: 'admin', method: 'GET', path: '/config/' });
      return [`the admin address answered with status ${res.status}`];
    } catch {
      return [];
    }
  });

  return results;
}

export function errorText(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === undefined ? err.message : `${code} ${err.message}`;
  }
  return String(err);
}
