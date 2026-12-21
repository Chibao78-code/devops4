// Calls from the browser to the api on the same origin, through Caddy (docs/specs/S1-09-web.md
// BR-W05): relative URL, no HTTP cache, a new x-request-id per call and a timeout. The request id of
// every outcome is known, even when no response came back, so the page can show it (BR-W50).
import { isObject } from './api-types.ts';

/** POST /api/orders waits longer than the api's own 10 s payment timeout (game day GD-2). */
export const ORDER_TIMEOUT_MS = 15_000;
export const DEFAULT_TIMEOUT_MS = 10_000;

export interface ApiCall {
  method?: 'GET' | 'POST' | 'PATCH';
  /** Relative path such as `/api/orders`. */
  path: string;
  body?: unknown;
  /** Admin JWT, sent as `Authorization: Bearer` (BR-W62). */
  token?: string;
  timeoutMs?: number;
}

export type ApiResult =
  | {
      kind: 'response';
      status: number;
      /** Parsed JSON, or undefined when the body is not JSON. */
      body: unknown;
      requestId: string;
      /** `Retry-After` in seconds, when present. */
      retryAfterSeconds?: number;
    }
  | { kind: 'network_error' | 'timeout'; requestId: string };

export interface ApiClientDeps {
  fetch: typeof fetch;
  randomUUID: () => string;
}

const browserDeps = (): ApiClientDeps => ({
  fetch: (input, init) => globalThis.fetch(input, init),
  randomUUID: () => globalThis.crypto.randomUUID(),
});

export async function callApi(
  call: ApiCall,
  deps: ApiClientDeps = browserDeps(),
): Promise<ApiResult> {
  const requestId = deps.randomUUID();
  const headers: Record<string, string> = { accept: 'application/json', 'x-request-id': requestId };
  if (call.body !== undefined) headers['content-type'] = 'application/json';
  if (call.token !== undefined) headers['authorization'] = `Bearer ${call.token}`;
  let response: Response;
  try {
    response = await deps.fetch(call.path, {
      method: call.method ?? 'GET',
      headers,
      body: call.body === undefined ? undefined : JSON.stringify(call.body),
      cache: 'no-store',
      credentials: 'same-origin',
      signal: AbortSignal.timeout(call.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch (err) {
    return { kind: isTimeout(err) ? 'timeout' : 'network_error', requestId };
  }
  let body: unknown;
  try {
    const text = await response.text();
    body = text === '' ? undefined : (JSON.parse(text) as unknown);
  } catch (err) {
    if (isTimeout(err)) return { kind: 'timeout', requestId };
    body = undefined;
  }
  const retryAfter = Number.parseInt(response.headers.get('retry-after') ?? '', 10);
  return {
    kind: 'response',
    status: response.status,
    body,
    requestId: requestIdOf(body, response.headers.get('x-request-id'), requestId),
    ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfterSeconds: retryAfter } : {}),
  };
}

/**
 * The id to show for a response: `request_id` of a JSON error body (api, or an error made by
 * Caddy), else the `x-request-id` response header, else the id this browser sent (BR-W50).
 */
export function requestIdOf(body: unknown, header: string | null, sent: string): string {
  if (isObject(body) && typeof body['request_id'] === 'string' && body['request_id'] !== '') {
    return body['request_id'];
  }
  return header !== null && header !== '' ? header : sent;
}

function isTimeout(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
}

/** The `error` code of a JSON error body, e.g. `out_of_stock`. */
export function errorCode(body: unknown): string | undefined {
  return isObject(body) && typeof body['error'] === 'string' ? body['error'] : undefined;
}
