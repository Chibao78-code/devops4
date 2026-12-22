// Everything web runs beside the Next.js server, started once per process from register() in
// src/instrumentation.ts (docs/specs/S1-09-web.md BR-W70 to BR-W74): configuration, logger and
// metrics on globalThis, the request hook of the app port, the internal port and graceful shutdown.
import {
  Chaos,
  closeServer,
  createInternalServer,
  createLogger,
  createMetrics,
  currentRequestId,
  GracefulShutdown,
  Health,
  listen,
  loadConfigOrExit,
} from '@flashmart/telemetry';
import type { Server } from 'node:http';
import { applyWebChaos, WEB_FAULTS } from './chaos.ts';
import { webEnv } from './config.ts';
import { createWebMetrics } from './metrics.ts';
import { RenderErrors } from './render-errors.ts';
import { installRequestHook } from './request-hook.ts';
import { revalidateEndpoint } from './revalidate-endpoint.ts';
import { findRuntime, installRuntime } from './runtime.ts';

export async function startWebRuntime(): Promise<void> {
  // register() runs once per server instance; never start a second internal server.
  if (findRuntime() !== undefined) return;

  const config = loadConfigOrExit(webEnv, 'web');
  const logger = createLogger({
    service: 'web',
    env: config.APP_ENV,
    version: config.VERSION,
    level: config.LOG_LEVEL,
  });
  // No exitOnFatalErrors here: Next.js keeps serving after an unhandled rejection on purpose
  // (node_modules/next/dist/server/node-environment-extensions/process-error-handlers.js).
  const metrics = createMetrics({ version: config.VERSION, commit: config.GIT_SHA });
  const webMetrics = createWebMetrics(metrics.registry);
  const renderErrors = new RenderErrors({ logger, webMetrics });
  installRuntime({ config, logger, metrics, webMetrics, renderErrors, currentRequestId });

  // Game day switch cache_errors (architecture.md section 8): inert unless CHAOS_ENABLED=true.
  const chaos = new Chaos({
    faults: WEB_FAULTS,
    appEnv: config.APP_ENV,
    chaosEnabled: config.CHAOS_ENABLED,
    token: config.CHAOS_TOKEN,
    metrics,
    logger,
  });

  // No dependency check: when the api is down, cached ISR pages are still served (BR-W71).
  const health = new Health();
  const internal = createInternalServer({
    metrics,
    health,
    logger,
    chaos,
    routes: {
      '/internal/revalidate': revalidateEndpoint({
        token: config.REVALIDATE_TOKEN,
        logger,
        webMetrics,
        // Next.js sets PORT to the port it really listens on before register() runs.
        appUrl: () => `http://127.0.0.1:${process.env['PORT'] ?? config.PORT}`,
      }),
    },
  });

  const shutdown = new GracefulShutdown({ logger, health });
  installRequestHook({
    logger,
    metrics,
    isExcluded: (server: Server) => server === internal,
    onServer: (server) => shutdown.addServer(server),
    around: (res, handle) => {
      applyWebChaos(chaos, res);
      return renderErrors.track(res, handle);
    },
  });
  shutdown.onCleanup('internal-server', () => closeServer(internal));
  if (config.NEXT_MANUAL_SIG_HANDLE !== undefined) {
    shutdown.listen();
  } else {
    logger.warn(
      { event: 'shutdown.handled_by_next' },
      'NEXT_MANUAL_SIG_HANDLE is not set: Next.js handles SIGTERM, /readyz will not turn 503 first',
    );
  }

  await listen(internal, config.INTERNAL_PORT, config.BIND_HOST);
  logger.info(
    { event: 'service.started', port: config.PORT, internal_port: config.INTERNAL_PORT },
    'web started',
  );
}
