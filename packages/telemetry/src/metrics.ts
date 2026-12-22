// Prometheus metrics every service exposes (architecture.md sections 7.1, 7.2).
// Labels env, service and instance are added by Prometheus at scrape time, never by the app.
import { Gauge, Histogram, Registry, collectDefaultMetrics } from '@prometheus-io/client';
import { tracingEnabled } from './tracing.ts';

/** Seconds. The SLO thresholds 0.25 s and 1 s are bucket boundaries (plan.md section 7). */
export const HTTP_DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

export interface MetricsOptions {
  version: string;
  commit: string;
  /** Node.js runtime metrics (event loop lag, heap, GC). Unit tests turn them off. */
  defaultMetrics?: boolean;
  /**
   * trace_id exemplars on http_server_request_duration_seconds (plan 13.2, latency panel to trace).
   * They need the OpenMetrics format, so /metrics switches to it. Default: on when tracing is on.
   */
  exemplars?: boolean;
}

export interface Metrics {
  registry: Registry;
  /** True when the HTTP histogram records trace_id exemplars (OpenMetrics registry). */
  exemplars: boolean;
  httpServerDuration: Histogram<'method' | 'route' | 'status_code'>;
  httpServerActive: Gauge;
  httpClientDuration: Histogram<'target' | 'operation' | 'outcome'>;
  buildInfo: Gauge<'version' | 'commit'>;
  chaosFaultEnabled: Gauge<'fault'>;
}

export function createMetrics(options: MetricsOptions): Metrics {
  const exemplars = options.exemplars ?? tracingEnabled();
  const registry = exemplars ? new Registry(Registry.OPENMETRICS_CONTENT_TYPE) : new Registry();
  if (options.defaultMetrics ?? true) {
    collectDefaultMetrics({ register: registry });
  }
  const registers = [registry];

  const metrics: Metrics = {
    registry,
    exemplars,
    httpServerDuration: new Histogram({
      name: 'http_server_request_duration_seconds',
      help: 'Duration of HTTP requests handled by this service, by route template.',
      labelNames: ['method', 'route', 'status_code'],
      buckets: HTTP_DURATION_BUCKETS,
      enableExemplars: exemplars,
      registers,
    }),
    httpServerActive: new Gauge({
      name: 'http_server_active_requests',
      help: 'HTTP requests currently being handled.',
      registers,
    }),
    httpClientDuration: new Histogram({
      name: 'flashmart_http_client_request_duration_seconds',
      help: 'Duration of outgoing HTTP calls. outcome is success, error or timeout.',
      labelNames: ['target', 'operation', 'outcome'],
      buckets: HTTP_DURATION_BUCKETS,
      registers,
    }),
    buildInfo: new Gauge({
      name: 'flashmart_build_info',
      help: 'Always 1. Labels carry the running version and commit; dashboards draw deploys from changes.',
      labelNames: ['version', 'commit'],
      registers,
    }),
    chaosFaultEnabled: new Gauge({
      name: 'flashmart_chaos_fault_enabled',
      help: '1 while a chaos fault is switched on (architecture.md section 8).',
      labelNames: ['fault'],
      registers,
    }),
  };
  metrics.buildInfo.set({ version: options.version, commit: options.commit }, 1);
  return metrics;
}
