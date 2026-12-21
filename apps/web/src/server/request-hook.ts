// Request id, HTTP metrics and the access log of the Next.js app port (docs/specs/S1-09-web.md BR-W53,
// TL decision D27). The standalone server of Next.js has no middleware that sees the response and no
// custom server, so register() wraps the `request` event of the HTTP server instead: every request
// runs inside telemetry's requestContext and httpTelemetry, like the Express services. The wrap is on
// http.Server.prototype.emit because Next.js creates its server before register() runs.
import {
  httpTelemetry,
  requestContext,
  type Logger,
  type Metrics,
  type RoutedRequest,
} from '@flashmart/telemetry';
import { Server, type ServerResponse } from 'node:http';
import { routeTemplate } from '../lib/route-label.ts';

export interface RequestHookOptions {
  logger: Logger;
  metrics: Metrics;
  /** Servers left alone, i.e. the internal port. */
  isExcluded: (server: Server) => boolean;
  /** Called once for each server, the first time it handles a request. */
  onServer?: (server: Server) => void;
  /** Wraps the handling of each request, e.g. to collect the render errors reported during it. */
  around?: <T>(res: ServerResponse, handle: () => T) => T;
}

type Emit = (this: Server, event: string | symbol, ...args: unknown[]) => boolean;

/** Installs the hook and returns a function that removes it (used by tests). */
export function installRequestHook(options: RequestHookOptions): () => void {
  const { logger, metrics } = options;
  const withContext = requestContext();
  const withTelemetry = httpTelemetry({ metrics, logger });
  // Static assets keep their metrics but get no access log line (spec section 6.2).
  const withMetricsOnly = httpTelemetry({ metrics, logger: logger.child({}, { level: 'silent' }) });
  const seen = new WeakSet<Server>();

  const proto = Server.prototype as unknown as { emit: Emit };
  const originalEmit = proto.emit;
  proto.emit = function emit(this: Server, event, ...args) {
    if (event !== 'request' || options.isExcluded(this)) {
      return originalEmit.call(this, event, ...args);
    }
    if (!seen.has(this)) {
      seen.add(this);
      options.onServer?.(this);
    }
    const req = args[0] as RoutedRequest;
    const res = args[1] as ServerResponse;
    const route = routeTemplate(req.url);
    // httpTelemetry reads the Express fields at the end of the request.
    req.baseUrl = '';
    req.route = { path: route };

    let handled = false;
    const telemetry = route === '/_next/static/*' ? withMetricsOnly : withTelemetry;
    const handle = () =>
      withContext(req, res, () => {
        telemetry(req, res, () => {
          handled = originalEmit.call(this, event, ...args);
        });
      });
    if (options.around === undefined) handle();
    else options.around(res, handle);
    return handled;
  };
  return () => {
    proto.emit = originalEmit;
  };
}
