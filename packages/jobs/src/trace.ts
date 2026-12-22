// Trace context in job data (plan 13.1, tracing): the W3C context of the producer span travels in the
// payload field `trace_context`, so the consumer span of the worker continues the same trace. The field
// is only written while tracing is on; the payload schemas ignore it (zod strips unknown keys).
import { traceCarrierFrom, type TraceCarrier } from '@flashmart/telemetry';

export const TRACE_CONTEXT_FIELD = 'trace_context';

/** `data` with the carrier added, or `data` itself when there is none (tracing off). */
export function withTraceContext<T extends object>(data: T, carrier: TraceCarrier | undefined): T {
  return carrier === undefined ? data : { ...data, [TRACE_CONTEXT_FIELD]: carrier };
}

/** The carrier stored in raw job data, or undefined when absent or malformed. */
export function traceContextOf(data: unknown): TraceCarrier | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  return traceCarrierFrom((data as Record<string, unknown>)[TRACE_CONTEXT_FIELD]);
}
