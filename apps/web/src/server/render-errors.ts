// onRequestError of src/instrumentation.ts (docs/specs/S1-09-web.md BR-W54): one page.render_failed
// line and one flashmart_page_render_errors_total per failed render. When a background re-render of an
// ISR page fails, Next.js keeps serving the old page, so this is the only signal of that failure.
//
// render_type cannot come from context.revalidateReason as the spec planned: Next.js 16.5 sets it to
// "stale" for every ISR render, the first one included (next/dist/server/app-render/app-render.js,
// createPrerenderErrorContext). So an error reported while the response is still open waits for the
// status: a 5xx reached the buyer ("request"); a 2xx means the old page was served ("revalidate").
// Next.js also reports the same error twice (from the render and from the route module); the second
// report of a digest within one request is dropped.
import { requestIdFrom, type Logger } from '@flashmart/telemetry';
import type { Instrumentation } from 'next';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ServerResponse } from 'node:http';
import { routeTemplate } from '../lib/route-label.ts';
import type { RenderType, WebMetrics } from './metrics.ts';

type OnRequestError = Instrumentation.onRequestError;
type ReportedError = Parameters<OnRequestError>[0];
type ErrorRequest = Parameters<OnRequestError>[1];
type ErrorContext = Parameters<OnRequestError>[2];

interface Report {
  error: ReportedError;
  request: ErrorRequest;
  context: ErrorContext;
}

interface Exchange {
  open: boolean;
  pending: Report[];
  seen: Set<unknown>;
}

export class RenderErrors {
  readonly #logger: Logger;
  readonly #webMetrics: WebMetrics;
  readonly #exchanges = new AsyncLocalStorage<Exchange>();

  constructor(deps: { logger: Logger; webMetrics: WebMetrics }) {
    this.#logger = deps.logger;
    this.#webMetrics = deps.webMetrics;
  }

  /** Runs one request of the app port; errors reported while it is open are logged when it ends. */
  track<T>(res: ServerResponse, fn: () => T): T {
    const exchange: Exchange = { open: true, pending: [], seen: new Set() };
    const end = () => {
      if (!exchange.open) return;
      exchange.open = false;
      const reachedBuyer = !res.writableFinished || res.statusCode >= 500;
      for (const report of exchange.pending)
        this.#write(report, reachedBuyer ? 'request' : 'revalidate');
      exchange.pending = [];
    };
    res.once('finish', end);
    res.once('close', end);
    return this.#exchanges.run(exchange, fn);
  }

  report(error: ReportedError, request: ErrorRequest, context: ErrorContext): void {
    const report = { error, request, context };
    const exchange = this.#exchanges.getStore();
    if (exchange === undefined) {
      // Not inside a tracked request (should not happen): the hint of Next.js is all there is.
      this.#write(report, context.revalidateReason === undefined ? 'request' : 'revalidate');
      return;
    }
    const key = digestOf(error) ?? error;
    if (exchange.seen.has(key)) return;
    exchange.seen.add(key);
    // After the response ended, only a background re-render can still fail.
    if (exchange.open) exchange.pending.push(report);
    else this.#write(report, 'revalidate');
  }

  #write({ error, request, context }: Report, renderType: RenderType): void {
    const route = routeTemplate(request.path);
    this.#webMetrics.pageRenderErrors.inc({ route, render_type: renderType });
    this.#logger.error(
      {
        event: 'page.render_failed',
        route,
        digest: digestOf(error),
        // The checked id (D30): a header that bypassed Caddy must not put arbitrary text in the log.
        request_id: requestIdFrom(request.headers['x-request-id']),
        render_type: renderType,
        route_type: context.routeType,
        err: error,
      },
      'page render failed',
    );
  }
}

function digestOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('digest' in error)) return undefined;
  return typeof error.digest === 'string' ? error.digest : undefined;
}
