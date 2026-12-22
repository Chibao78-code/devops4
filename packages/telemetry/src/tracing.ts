// Distributed tracing helpers (plan 13.1 "Sprint 3b", TL decision D43). Only @opentelemetry/api is used
// here: without a started SDK (OTEL_EXPORTER_OTLP_ENDPOINT unset, register-tracing.ts) every call is a
// no-op, so tests and local runs behave as before. The SDK itself lives in tracing-sdk.ts.
import {
  context,
  isSpanContextValid,
  propagation,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Span,
} from '@opentelemetry/api';

export const TRACER_NAME = '@flashmart/telemetry';

/** Tracing is opt-in: on only when an OTLP endpoint is configured (http://tempo:4318 in Compose). */
export function tracingEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env['OTEL_EXPORTER_OTLP_ENDPOINT'] ?? '').trim() !== '';
}

/** W3C trace context (https://www.w3.org/TR/trace-context/) as carried in a job payload. */
export interface TraceCarrier {
  traceparent: string;
  tracestate?: string;
}

const TRACEPARENT = /^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;

/** The trace id of the active span, for the `trace_id` log field; undefined without a valid span. */
export function currentTraceId(): string | undefined {
  const spanContext = trace.getActiveSpan()?.spanContext();
  return spanContext !== undefined && isSpanContextValid(spanContext)
    ? spanContext.traceId
    : undefined;
}

/** The context of the active span in W3C form; undefined when tracing is off or no span is active. */
export function currentTraceCarrier(): TraceCarrier | undefined {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  const traceparent = carrier['traceparent'];
  if (traceparent === undefined) return undefined;
  const tracestate = carrier['tracestate'];
  return tracestate === undefined || tracestate === ''
    ? { traceparent }
    : { traceparent, tracestate };
}

/** A carrier read back from a job payload, or undefined when the value is missing or malformed. */
export function traceCarrierFrom(value: unknown): TraceCarrier | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { traceparent, tracestate } = value as Record<string, unknown>;
  if (typeof traceparent !== 'string' || !TRACEPARENT.test(traceparent)) return undefined;
  return typeof tracestate === 'string' && tracestate.length <= 512
    ? { traceparent, tracestate }
    : { traceparent };
}

/** Sets an attribute on the active span (no-op without one), e.g. `request_id` (architecture.md 7.4). */
export function setActiveSpanAttribute(key: string, value: string | number | boolean): void {
  trace.getActiveSpan()?.setAttribute(key, value);
}

let sdkShutdown: (() => Promise<void>) | undefined;

/** Called by register-tracing.ts once the SDK runs. */
export function setTracingShutdown(fn: () => Promise<void>): void {
  sdkShutdown = fn;
}

/**
 * Sends the spans still batched and stops the SDK, within `timeoutMs`; a no-op when tracing is off.
 * GracefulShutdown calls it last, since process.exit() skips 'beforeExit'.
 */
export async function shutdownTracing(timeoutMs = 2_000): Promise<void> {
  const fn = sdkShutdown;
  if (fn === undefined) return;
  sdkShutdown = undefined;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    fn().catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]);
  clearTimeout(timer);
}

async function inSpan<T>(span: Span, fn: () => Promise<T>): Promise<T> {
  try {
    return await context.with(trace.setSpan(context.active(), span), fn);
  } catch (err) {
    if (err instanceof Error) span.recordException(err);
    span.setStatus({
      code: SpanStatusCode.ERROR,
      message: err instanceof Error ? err.message : String(err),
    });
    throw err;
  } finally {
    span.end();
  }
}

const messaging = (queue: string, operation: string): Attributes => ({
  'messaging.system': 'bullmq',
  'messaging.destination.name': queue,
  'messaging.operation.type': operation,
});

/**
 * Runs `fn` in a PRODUCER span `<queue> publish`. `fn` receives the context of that span, to store in
 * the job data, so the worker continues the same trace (undefined when tracing is off).
 */
export function withProducerSpan<T>(
  queue: string,
  attributes: Attributes,
  fn: (carrier: TraceCarrier | undefined) => Promise<T>,
): Promise<T> {
  const span = trace.getTracer(TRACER_NAME).startSpan(`${queue} publish`, {
    kind: SpanKind.PRODUCER,
    attributes: { ...messaging(queue, 'send'), ...attributes },
  });
  return inSpan(span, () => fn(currentTraceCarrier()));
}

/**
 * Runs `fn` in a CONSUMER span `<queue> process` whose parent is the producer span in `carrier` (the
 * job data), so request -> job -> follow-up job is one trace. A missing carrier starts a new trace.
 */
export function withConsumerSpan<T>(
  queue: string,
  carrier: TraceCarrier | undefined,
  attributes: Attributes,
  fn: () => Promise<T>,
): Promise<T> {
  const parent =
    carrier === undefined ? context.active() : propagation.extract(context.active(), carrier);
  const span = trace
    .getTracer(TRACER_NAME)
    .startSpan(
      `${queue} process`,
      { kind: SpanKind.CONSUMER, attributes: { ...messaging(queue, 'process'), ...attributes } },
      parent,
    );
  return context.with(parent, () => inSpan(span, fn));
}
