// One set of configuration, logger and metrics for the whole web process (docs/specs/S1-09-web.md
// BR-W70, I-04). Next.js bundles instrumentation.ts, each page and each Route Handler separately, and
// every bundle that imports @flashmart/telemetry gets its own copy of it: its own metric registry and
// its own AsyncLocalStorage. register() creates the objects once and keeps them on globalThis under a
// process-wide symbol; pages and handlers read them here instead of creating their own.
import type { Logger, Metrics } from '@flashmart/telemetry';
import type { WebConfig } from './config.ts';
import type { WebMetrics } from './metrics.ts';
import type { RenderErrors } from './render-errors.ts';

export interface WebRuntime {
  config: WebConfig;
  logger: Logger;
  metrics: Metrics;
  webMetrics: WebMetrics;
  renderErrors: RenderErrors;
  /**
   * Request id of the request being handled. It reads the AsyncLocalStorage of the telemetry copy
   * that register() used, the one the request hook runs every request in.
   */
  currentRequestId: () => string | undefined;
}

const RUNTIME_KEY = Symbol.for('flashmart.web.runtime');

type GlobalWithRuntime = typeof globalThis & { [RUNTIME_KEY]?: WebRuntime };

export function installRuntime(runtime: WebRuntime): void {
  (globalThis as GlobalWithRuntime)[RUNTIME_KEY] = runtime;
}

/** The runtime, or undefined before register() ran (for example while `next build` prerenders). */
export function findRuntime(): WebRuntime | undefined {
  return (globalThis as GlobalWithRuntime)[RUNTIME_KEY];
}

export function webRuntime(): WebRuntime {
  const runtime = findRuntime();
  if (runtime === undefined) {
    throw new Error('web runtime missing: instrumentation register() has not run in this process');
  }
  return runtime;
}
