// Loaded with `node --import @flashmart/telemetry/register-tracing src/main.ts` (package.json, Dockerfiles).
// When OTEL_EXPORTER_OTLP_ENDPOINT is set it registers the ESM loader hook of OpenTelemetry and starts
// the SDK before the app's modules are loaded, so http, express, pg, ioredis and undici are patched.
// Otherwise it does nothing at all: no hook, no SDK, no extra module loaded (plan 13.1, opt-in).
import { register } from 'node:module';
import { setTracingShutdown, tracingEnabled } from './tracing.ts';

if (tracingEnabled()) {
  register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);
  const { startTracing } = await import('./tracing-sdk.ts');
  const tracing = startTracing();
  // GracefulShutdown sends the spans still batched before it exits (shutdownTracing).
  setTracingShutdown(() => tracing.shutdown());
}
