// Request context carried across async calls with AsyncLocalStorage (architecture.md section 7.4).
// Every log line written while handling a request gets its request_id without passing it around.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { setActiveSpanAttribute } from './tracing.ts';

export interface RequestContext {
  requestId: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/**
 * Runs `fn` with `context`. With tracing on, the active span (the HTTP server span of a request, the
 * consumer span of a job) also gets the attribute `request_id`, so Tempo finds a trace by request id.
 */
export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  setActiveSpanAttribute('request_id', context.requestId);
  return storage.run(context, fn);
}

export function currentRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}

// Caddy sends a UUID. Anything else from outside is replaced, so a client cannot put
// arbitrary text into every log line of its request.
const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/** The incoming `x-request-id` when it is safe to log, otherwise a new UUID. */
export function requestIdFrom(header: string | string[] | undefined): string {
  const value = Array.isArray(header) ? header[0] : header;
  return value !== undefined && SAFE_REQUEST_ID.test(value) ? value : randomUUID();
}
