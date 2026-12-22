// Structured JSON logs on stdout, one object per line (architecture.md section 7.3).
import pino, { type DestinationStream, type Logger } from 'pino';
import { currentRequestId } from './context.ts';
import { currentTraceId } from './tracing.ts';

export type { Logger } from 'pino';

/**
 * Fields replaced by [REDACTED] before a line is written. The `*.` paths cover one level of nesting,
 * the bare names cover the top level. Alloy masks e-mail addresses and phone numbers again (S3-04).
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  '*.password',
  '*.token',
  '*.email',
  '*.phone',
  '*.signature',
  'password',
  'token',
  'email',
  'phone',
  'signature',
];

export interface LoggerOptions {
  service: string;
  env: string;
  version: string;
  level?: string;
  /** Defaults to stdout. Tests pass an in-memory stream. */
  destination?: DestinationStream;
}

export function createLogger(options: LoggerOptions): Logger {
  return pino(
    {
      level: options.level ?? 'info',
      base: { service: options.service, env: options.env, version: options.version },
      timestamp: pino.stdTimeFunctions.isoTime,
      messageKey: 'msg',
      // "info" instead of pino's numeric 30, so LogQL filters read naturally.
      formatters: { level: (label) => ({ level: label }) },
      redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
      serializers: { err: pino.stdSerializers.err },
      // Fields passed to the log call win over the mixin (pino's default merge strategy).
      // trace_id only while a span is active (tracing on, plan 13.1): a field, never a Loki label.
      mixin: () => {
        const requestId = currentRequestId();
        const traceId = currentTraceId();
        return {
          ...(requestId === undefined ? {} : { request_id: requestId }),
          ...(traceId === undefined ? {} : { trace_id: traceId }),
        };
      },
    },
    options.destination,
  );
}
