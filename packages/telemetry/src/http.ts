// HTTP middleware for the Express apps: request_id context, RED metrics and one access log line per
// request (architecture.md sections 7.1 to 7.4). Typed against node:http so the package needs no Express.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { currentRequestId, requestIdFrom, runWithRequestContext } from './context.ts';
import type { Logger } from './logger.ts';
import type { Metrics } from './metrics.ts';
import { currentTraceId } from './tracing.ts';

/** The fields of an Express request this module reads. */
export interface RoutedRequest extends IncomingMessage {
  baseUrl?: string;
  route?: { path?: unknown };
}

type Next = (err?: unknown) => void;

const KNOWN_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

/** Label for requests no route matched. The real URL is never a label value (cardinality). */
export const UNMATCHED_ROUTE = 'unmatched';

/** Status label for requests the client abandoned before the response was sent (nginx convention). */
export const CLIENT_CLOSED_STATUS = 499;

export function methodLabel(method: string | undefined): string {
  const upper = (method ?? '').toUpperCase();
  return KNOWN_METHODS.has(upper) ? upper : 'OTHER';
}

/**
 * The route template, e.g. `/api/orders/:id`. Register routes with their full path: Express resets
 * `req.baseUrl` when an error leaves a mounted router, which would drop the prefix from the label.
 */
export function routeLabel(req: RoutedRequest): string {
  const path = req.route?.path;
  return typeof path === 'string' ? `${req.baseUrl ?? ''}${path}` : UNMATCHED_ROUTE;
}

/**
 * Reads `x-request-id` (Caddy sets it) or creates one, echoes it on the response and runs the rest of
 * the request inside its context. Must be the first middleware.
 */
export function requestContext() {
  return (req: IncomingMessage, res: ServerResponse, next: Next): void => {
    const requestId = requestIdFrom(req.headers['x-request-id']);
    req.headers['x-request-id'] = requestId;
    res.setHeader('x-request-id', requestId);
    runWithRequestContext({ requestId }, () => {
      // Body parsers continue from 'data' and 'end' events, which the HTTP parser emits outside this
      // context. Binding emit keeps request_id in every log line written after the body is read.
      req.emit = AsyncLocalStorage.bind<typeof req.emit>(req.emit.bind(req));
      next();
    });
  };
}

export interface HttpTelemetryOptions {
  metrics: Metrics;
  logger: Logger;
  /**
   * Extra labels of the duration histogram, read when the request ends. Only the GD-5 game day image
   * uses it (apps/api/src/chaos-variant.ts): ids as labels are forbidden (architecture.md 7.1).
   */
  extraLabels?: (req: RoutedRequest) => Record<string, string>;
}

/** Records `http_server_request_duration_seconds`, `http_server_active_requests` and the access log. */
export function httpTelemetry({ metrics, logger, extraLabels }: HttpTelemetryOptions) {
  return (req: RoutedRequest, res: ServerResponse, next: Next): void => {
    const started = process.hrtime.bigint();
    const requestId = currentRequestId();
    // Read now: when the response ends the request span may already be closed (tracing on only).
    const traceId = metrics.exemplars ? currentTraceId() : undefined;
    metrics.httpServerActive.inc();

    let recorded = false;
    const record = (): void => {
      if (recorded) return;
      recorded = true;
      metrics.httpServerActive.dec();

      const seconds = Number(process.hrtime.bigint() - started) / 1e9;
      const status = res.writableFinished ? res.statusCode : CLIENT_CLOSED_STATUS;
      const method = methodLabel(req.method);
      const route = routeLabel(req);
      const labels = { method, route, status_code: String(status), ...extraLabels?.(req) };
      if (traceId === undefined) {
        metrics.httpServerDuration.observe(labels, seconds);
      } else {
        // The client types exemplar labels like series labels; trace_id is the exemplar's own label.
        const exemplarLabels = { trace_id: traceId } as Record<string, string>;
        metrics.httpServerDuration.observe({ labels, value: seconds, exemplarLabels });
      }

      const cfId = req.headers['x-amz-cf-id'];
      const fields = {
        request_id: requestId,
        http: { method, route, status_code: status, duration_ms: Math.round(seconds * 1000) },
        ...(typeof cfId === 'string' ? { cf_id: cfId } : {}),
      };
      const message =
        status === CLIENT_CLOSED_STATUS ? 'request aborted by client' : 'request completed';
      if (status >= 500 && status !== CLIENT_CLOSED_STATUS) {
        logger.error(fields, message);
      } else {
        logger.info(fields, message);
      }
    };
    res.once('finish', record);
    res.once('close', record);
    next();
  };
}
