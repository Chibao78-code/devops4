// The OpenTelemetry Node SDK (plan 13.1, D43): spans of http, express, pg, ioredis and undici (fetch)
// to Tempo over OTLP/HTTP. Started by register-tracing.ts before the app's modules load; loaded only
// when OTEL_EXPORTER_OTLP_ENDPOINT is set.
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ExpressInstrumentation, ExpressLayerType } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import type { IncomingMessage } from 'node:http';
import { basename } from 'node:path';

/** Internal ports 94xx: /metrics, /healthz and /readyz every few seconds are noise, not traces. */
const INTERNAL_PATHS = /^\/(metrics|healthz|readyz)(\?|$)/;

export interface TracingOptions {
  /** service.name; default OTEL_SERVICE_NAME, then the folder name (apps/api -> api). */
  service?: string;
  env?: Record<string, string | undefined>;
}

export interface TracingHandle {
  sdk: NodeSDK;
  service: string;
  shutdown(): Promise<void>;
}

export function startTracing(options: TracingOptions = {}): TracingHandle {
  const env = options.env ?? process.env;
  const service = options.service ?? env['OTEL_SERVICE_NAME'] ?? basename(process.cwd());
  // Traces only: the SDK would otherwise also look for OTLP metrics and logs exporters.
  env['OTEL_METRICS_EXPORTER'] ??= 'none';
  env['OTEL_LOGS_EXPORTER'] ??= 'none';

  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      'service.name': service,
      'service.version': env['VERSION'] ?? '0.0.0-dev',
      'deployment.environment.name': env['APP_ENV'] ?? 'local',
    }),
    // Endpoint from OTEL_EXPORTER_OTLP_ENDPOINT (+ /v1/traces), batched.
    traceExporter: new OTLPTraceExporter(),
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (req: IncomingMessage) => INTERNAL_PATHS.test(req.url ?? ''),
      }),
      // Middleware spans add nothing to the request span; routers and handlers stay.
      new ExpressInstrumentation({ ignoreLayersType: [ExpressLayerType.MIDDLEWARE] }),
      // Statement text only, never the values (they can be e-mail addresses: telemetry-policy.md).
      new PgInstrumentation({ enhancedDatabaseReporting: false }),
      new IORedisInstrumentation({ dbStatementSerializer: (command) => command }),
      new UndiciInstrumentation(),
    ],
  });
  sdk.start();
  return { sdk, service, shutdown: () => sdk.shutdown() };
}
