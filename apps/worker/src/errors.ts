// `error_code` of the worker's failure events (spec section 7.2): `http_<status>` for an HTTP answer,
// `timeout` for a deadline, `smtp_<code>` for an SMTP refusal, the Node.js code for a network error
// (`ECONNREFUSED`...) and the exception name for AWS (`AccessDenied`).
import { isTimeout } from '@flashmart/telemetry';

/** A call that got an HTTP answer other than the one that means success. */
export class HttpStatusError extends Error {
  readonly status: number;

  constructor(target: string, status: number) {
    super(`${target} answered HTTP ${status}`);
    this.name = 'HttpStatusError';
    this.status = status;
  }
}

interface ErrorFields {
  responseCode?: unknown;
  originalCode?: unknown;
  code?: unknown;
  cause?: unknown;
}

export function errorCode(err: unknown): string {
  if (err instanceof HttpStatusError) return `http_${err.status}`;
  if (!(err instanceof Error)) return 'unknown';
  // fetch with AbortSignal.timeout throws TimeoutError; an aborted AWS SDK call throws AbortError.
  if (isTimeout(err) || err.name === 'AbortError') return 'timeout';
  const { responseCode, originalCode, code, cause } = err as ErrorFields;
  if (typeof responseCode === 'number') return `smtp_${responseCode}`;
  // nodemailer replaces a socket error's code with ESOCKET and keeps the system code here.
  if (typeof originalCode === 'string') return originalCode;
  // fetch reports network errors as TypeError('fetch failed') with the system error as cause.
  const causeCode = (cause as ErrorFields | undefined)?.code;
  if (typeof causeCode === 'string') return causeCode;
  if (typeof code === 'string') return code;
  return err.name === 'Error' ? 'unknown' : err.name;
}
