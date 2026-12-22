// @flashmart/telemetry: the operational conventions of architecture.md section 7, shared by every service.
export {
  baseEnv,
  ConfigError,
  loadConfig,
  loadConfigOrExit,
  tracingEnv,
  type BaseConfig,
} from './config.ts';
export {
  currentRequestId,
  requestIdFrom,
  runWithRequestContext,
  type RequestContext,
} from './context.ts';
export { createLogger, REDACT_PATHS, type Logger, type LoggerOptions } from './logger.ts';
export {
  createMetrics,
  HTTP_DURATION_BUCKETS,
  type Metrics,
  type MetricsOptions,
} from './metrics.ts';
export {
  CLIENT_CLOSED_STATUS,
  httpTelemetry,
  methodLabel,
  requestContext,
  routeLabel,
  UNMATCHED_ROUTE,
  type RoutedRequest,
} from './http.ts';
export { Health, READINESS_TIMEOUT_MS, type HealthCheck, type ReadinessReport } from './health.ts';
export {
  Chaos,
  MIN_CHAOS_TOKEN_LENGTH,
  type ChaosOptions,
  type ChaosUpdate,
  type FaultDefinition,
} from './chaos.ts';
export { CACHEABLE_ERROR_CACHE_CONTROL, makeErrorsCacheable } from './chaos-http.ts';
export {
  closeServer,
  createInternalServer,
  listen,
  type InternalRoute,
  type InternalServerOptions,
} from './internal-server.ts';
export { DRAIN_TIMEOUT_MS, GracefulShutdown, type ShutdownOptions } from './shutdown.ts';
export {
  instrumentedFetch,
  isTimeout,
  type ClientCall,
  type ClientOutcome,
  type ClientResponse,
} from './http-client.ts';
export { exitOnFatalErrors } from './process.ts';
export {
  currentTraceCarrier,
  currentTraceId,
  shutdownTracing,
  traceCarrierFrom,
  tracingEnabled,
  withConsumerSpan,
  withProducerSpan,
  type TraceCarrier,
} from './tracing.ts';
export { Counter, Gauge, Histogram, Registry } from '@prometheus-io/client';
