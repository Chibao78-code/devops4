// Cache-Control policies (architecture.md section 6) and the JSON error responses of the api.
import { currentRequestId, type Logger } from '@flashmart/telemetry';
import type { NextFunction, Request, Response } from 'express';

export const CACHE_CONTROL = {
  productList: 'public, s-maxage=30',
  productDetail: 'public, s-maxage=600',
  /** Orders, admin and payment routes: never stored by CloudFront or the browser. */
  private: 'private, no-store',
  /** Every error response. A cached 5xx would keep serving the outage after the fix. */
  error: 'no-store',
} as const;

export function cacheControl(value: string) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('cache-control', value);
    next();
  };
}

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;
  /** Response headers of this error, e.g. Retry-After of a 429 or WWW-Authenticate of a 401. */
  readonly headers: Record<string, string>;

  constructor(
    status: number,
    code: string,
    details: Record<string, unknown> = {},
    headers: Record<string, string> = {},
  ) {
    super(code);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.headers = headers;
  }
}

/** One `path: message` per zod issue. Never the values: they may hold a password or a token. */
export function problemsOf(issues: readonly { path: PropertyKey[]; message: string }[]): string[] {
  return issues.map((issue) => `${issue.path.map(String).join('.') || '(body)'}: ${issue.message}`);
}

/** 400 invalid_request with the problems of a body that failed validation (admin routes). */
export function invalidRequest(problems: string[]): HttpError {
  return new HttpError(400, 'invalid_request', { problems });
}

export function notFound(_req: Request, res: Response): void {
  res.setHeader('cache-control', CACHE_CONTROL.error);
  res.status(404).json({ error: 'not_found', request_id: currentRequestId() });
}

/**
 * pg-pool's error when no connection frees up within connectionTimeoutMillis (pg-pool index.js). It
 * has no code, only this message; Drizzle may wrap it, so the cause chain is searched too.
 */
export const POOL_TIMEOUT_MESSAGE = 'timeout exceeded when trying to connect';

/** True when the database pool stayed full past its acquire timeout: overload, not a bug (D80). */
export function isPoolTimeout(err: unknown): boolean {
  for (let current = err, depth = 0; current instanceof Error && depth < 5; depth += 1) {
    if (current.message === POOL_TIMEOUT_MESSAGE) return true;
    current = current.cause;
  }
  return false;
}

/** Errors thrown by express.json(): they carry `type` and a 4xx `status`. */
export function bodyParserError(err: unknown): { status: number; code: string } | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const { status, type } = err as { status?: unknown; type?: unknown };
  if (typeof status !== 'number' || status < 400 || status >= 500 || typeof type !== 'string') {
    return undefined;
  }
  const codes: Record<string, string> = {
    'entity.parse.failed': 'invalid_json',
    'entity.too.large': 'payload_too_large',
  };
  return { status, code: codes[type] ?? 'bad_request' };
}

export function errorHandler(logger: Logger) {
  return (err: unknown, _req: Request, res: Response, next: NextFunction): void => {
    if (res.headersSent) {
      next(err);
      return;
    }
    let status = 500;
    let body: Record<string, unknown> = { error: 'internal_error' };
    if (err instanceof HttpError) {
      status = err.status;
      body = { error: err.code, ...err.details };
      for (const [name, value] of Object.entries(err.headers)) res.setHeader(name, value);
    } else {
      const parsed = bodyParserError(err);
      if (parsed) {
        status = parsed.status;
        body = { error: parsed.code };
      } else if (isPoolTimeout(err)) {
        // Every pooled connection stayed busy past the acquire timeout: the database is the
        // bottleneck (GD-1). A retryable 503, not a 500 with a stack trace per request (D80).
        status = 503;
        body = { error: 'database_busy' };
        res.setHeader('retry-after', '1');
        logger.warn({ event: 'db.pool_exhausted' }, 'database pool exhausted');
      } else {
        logger.error({ err }, 'request failed');
      }
    }
    if (res.getHeader('cache-control') !== CACHE_CONTROL.private) {
      res.setHeader('cache-control', CACHE_CONTROL.error);
    }
    // The request id lets a user report the error (architecture.md section 7.4).
    res.status(status).json({ ...body, request_id: currentRequestId() });
  };
}
