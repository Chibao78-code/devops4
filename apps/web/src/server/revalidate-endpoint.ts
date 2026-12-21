// POST /internal/revalidate on the internal port (TL decision D15, docs/specs/S1-09-web.md BR-W73,
// BR-W74). The worker calls it after a price or stock change. Next.js only allows revalidateTag in a
// Server Function or a Route Handler (payments-and-jobs.md I-06), and this server is neither, so after
// checking the token and the body it forwards the call to the Route Handler on the app port
// (src/app/internal/revalidate/route.ts), which checks both again and calls revalidateTag.
import {
  currentRequestId,
  requestIdFrom,
  runWithRequestContext,
  type InternalRoute,
  type Logger,
} from '@flashmart/telemetry';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  bearerToken,
  MAX_REVALIDATE_BODY_BYTES,
  parseRevalidateBody,
  tokenMatches,
} from '../lib/revalidate.ts';
import type { RevalidateResult, WebMetrics } from './metrics.ts';

export const FORWARD_TIMEOUT_MS = 4_000;

export interface RevalidateEndpointDeps {
  token: string;
  logger: Logger;
  webMetrics: WebMetrics;
  /** Base URL of the app port, e.g. `http://127.0.0.1:3000`; read per call (PORT is set late). */
  appUrl: () => string;
  /** Replaced in tests. */
  fetch?: typeof fetch;
}

export function revalidateEndpoint(deps: RevalidateEndpointDeps): InternalRoute {
  const doFetch = deps.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const count = (result: RevalidateResult) => deps.webMetrics.revalidations.inc({ result });

  // The caller's x-request-id (the worker passes the admin's) is in every log line of the call.
  return (req, res) =>
    runWithRequestContext({ requestId: requestIdFrom(req.headers['x-request-id']) }, () =>
      handle(req, res),
    );

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' });
      return;
    }
    const authorization = req.headers.authorization;
    if (!tokenMatches(bearerToken(authorization), deps.token)) {
      count('unauthorized');
      deps.logger.warn(
        { event: 'cache.revalidate_rejected', reason: 'unauthorized' },
        'revalidate rejected',
      );
      req.resume();
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }
    const raw = await readBody(req, MAX_REVALIDATE_BODY_BYTES);
    const parsed =
      raw === undefined
        ? ({
            ok: false,
            problems: [`body: larger than ${MAX_REVALIDATE_BODY_BYTES} bytes`],
          } as const)
        : parseRevalidateBody(raw);
    if (!parsed.ok) {
      count('invalid');
      deps.logger.warn(
        { event: 'cache.revalidate_rejected', reason: 'invalid_body', problems: parsed.problems },
        'revalidate rejected',
      );
      sendJson(res, 400, { error: 'invalid_request', problems: parsed.problems });
      return;
    }

    const requestId = currentRequestId();
    let failure: { error_code: string; err?: unknown } | undefined;
    let answer: { status: number; body: string } | undefined;
    try {
      const response = await doFetch(new URL('/internal/revalidate', deps.appUrl()), {
        method: 'POST',
        headers: {
          authorization: authorization ?? '',
          'content-type': 'application/json',
          ...(requestId === undefined ? {} : { 'x-request-id': requestId }),
        },
        body: raw,
        signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
      });
      answer = { status: response.status, body: await response.text() };
      if (answer.status !== 200) failure = { error_code: `http_${answer.status}` };
    } catch (err) {
      failure = { error_code: errorCode(err), err };
    }
    if (failure !== undefined || answer === undefined) {
      count('failed');
      deps.logger.error(
        { event: 'cache.revalidate_failed', ...(failure ?? { error_code: 'unknown' }) },
        'revalidate failed',
      );
      sendJson(res, 502, { error: 'revalidate_failed' });
      return;
    }
    count('revalidated');
    deps.logger.info(
      { event: 'cache.revalidated', tags: parsed.tags, tags_count: parsed.tags.length },
      'cache revalidated',
    );
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(answer.body);
  }
}

/** The body as text, or undefined when it is larger than `limit` bytes (the rest is not read). */
function readBody(req: IncomingMessage, limit: number): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        req.resume();
        resolve(undefined);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!done) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function errorCode(err: unknown): string {
  if (err instanceof Error && err.name === 'TimeoutError') return 'timeout';
  const cause = err instanceof Error ? (err.cause as { code?: unknown } | undefined) : undefined;
  return typeof cause?.code === 'string' ? cause.code : 'network_error';
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(body));
}
