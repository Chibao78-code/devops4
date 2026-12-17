// Outgoing HTTP calls with `flashmart_http_client_request_duration_seconds` and request_id propagation.
import { currentRequestId } from './context.ts';
import type { Metrics } from './metrics.ts';

export interface ClientCall {
  /** Service called, e.g. `payment-mock`. A fixed name, never a URL. */
  target: string;
  /** Fixed operation name, e.g. `create_session`. */
  operation: string;
  timeoutMs: number;
}

export interface ClientResponse {
  status: number;
  ok: boolean;
  headers: Headers;
  body: string;
}

export type ClientOutcome = 'success' | 'error' | 'timeout';

/**
 * Calls `url` and reads the whole body within `timeoutMs`. The duration covers headers and body.
 * Outcome is `success` for 2xx, `error` for other statuses and network errors, `timeout` when the
 * deadline passed. Network errors and timeouts are rethrown.
 */
export async function instrumentedFetch(
  metrics: Metrics,
  call: ClientCall,
  url: string | URL,
  init: RequestInit = {},
): Promise<ClientResponse> {
  const headers = new Headers(init.headers);
  const requestId = currentRequestId();
  if (requestId !== undefined && !headers.has('x-request-id')) {
    headers.set('x-request-id', requestId);
  }
  const end = metrics.httpClientDuration.startTimer({
    target: call.target,
    operation: call.operation,
  });
  try {
    const response = await fetch(url, {
      ...init,
      headers,
      signal: AbortSignal.timeout(call.timeoutMs),
    });
    const body = await response.text();
    end({ outcome: response.ok ? 'success' : 'error' });
    return { status: response.status, ok: response.ok, headers: response.headers, body };
  } catch (err) {
    end({ outcome: isTimeout(err) ? 'timeout' : 'error' });
    throw err;
  }
}

export function isTimeout(err: unknown): boolean {
  return err instanceof Error && err.name === 'TimeoutError';
}
