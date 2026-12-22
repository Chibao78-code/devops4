// freshness-exporter entry point (plan S5-11). Runs on the monitoring host next to Prometheus.
//   npm run dev -w @flashmart/freshness-exporter    (reads ../../.env, restarts on change)
import {
  closeServer,
  createInternalServer,
  createLogger,
  createMetrics,
  exitOnFatalErrors,
  GracefulShutdown,
  Health,
  listen,
  loadConfigOrExit,
} from '@flashmart/telemetry';
import { freshnessEnv } from './config.ts';
import { FreshnessExporter } from './freshness.ts';

const config = loadConfigOrExit(freshnessEnv, 'freshness-exporter');
const logger = createLogger({
  service: 'freshness-exporter',
  env: config.APP_ENV,
  version: config.VERSION,
  level: config.LOG_LEVEL,
});
exitOnFatalErrors(logger);

const metrics = createMetrics({ version: config.VERSION, commit: config.GIT_SHA });
const exporter = new FreshnessExporter({
  metrics,
  logger,
  cdnBaseUrl: config.FRESHNESS_CDN_BASE_URL,
  originBaseUrl: config.FRESHNESS_ORIGIN_BASE_URL,
  intervalMs: config.FRESHNESS_INTERVAL_SECONDS * 1000,
  timeoutMs: config.FRESHNESS_TIMEOUT_MS,
  productId: config.FRESHNESS_PRODUCT_ID,
});

// Ready once a comparison finished recently. A CDN or origin failure is a measurement
// (flashmart_cdn_probe_success 0), not a reason to restart the exporter.
const health = new Health({ comparisons: () => exporter.checkRecent() });
const internal = createInternalServer({ metrics, health, logger });

const shutdown = new GracefulShutdown({ logger, health });
shutdown.onCleanup('comparisons', () => exporter.stop());
shutdown.onCleanup('internal-server', () => closeServer(internal));
shutdown.listen();

await listen(internal, config.INTERNAL_PORT, config.BIND_HOST);
exporter.start();
logger.info(
  {
    event: 'service.started',
    internal_port: config.INTERNAL_PORT,
    interval_seconds: config.FRESHNESS_INTERVAL_SECONDS,
    product_fixed: config.FRESHNESS_PRODUCT_ID !== undefined,
  },
  'service.started',
);
