// payment-mock: a simulated payment gateway (docs/specs/payments-and-jobs.md section 3,
// contract in docs/specs/payment-mock-openapi.yaml).
//   POST /sessions                    api only, on the internal network (Caddy routes only /pay/*)
//   GET  /pay/:session_id             payment page
//   POST /pay/:session_id             the page's form (status=succeeded|failed), answers 303
//   POST /pay/:session_id/complete    the same without the page, for k6 and tests, answers JSON
// Completing a session schedules the signed callback to the api (callbacks.ts).
import {
  Chaos,
  createMetrics,
  currentRequestId,
  httpTelemetry,
  requestContext,
  type Logger,
  type Metrics,
} from '@flashmart/telemetry';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { CallbackDispatcher, serializeCallback } from './callbacks.ts';
import { PAYMENT_FAULTS } from './faults.ts';
import { createPaymentMockMetrics, type PaymentMockMetrics } from './metrics.ts';
import { errorPage, paymentPage, type ErrorPageKind } from './page.ts';
import {
  PAYMENT_STATUSES,
  SessionStore,
  type CompleteResult,
  type PaymentStatus,
  type Session,
} from './sessions.ts';

/** Every response, pages and errors included: never stored by CloudFront or the browser. */
const NO_STORE = 'private, no-store';
const CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'";

export const MAX_AMOUNT_VND = 2_147_483_647;
/** A session may not outlive this, counted from its creation (BR-P02). */
export const MAX_SESSION_LIFETIME_MS = 60 * 60_000;

/**
 * A same-origin path (BR-P02): one leading slash, never `//` or `/\`, which browsers read as another
 * host. That blocks open redirects through the 303 of the payment form.
 */
const returnPath = z
  .string()
  .max(512)
  .regex(/^\/(?![/\\])\S*$/, 'must be a path on this site, starting with a single /');

export const sessionRequestSchema = z.object({
  order_id: z.guid(),
  amount_vnd: z.number().int().min(1).max(MAX_AMOUNT_VND),
  return_url: returnPath,
  expires_at: z.iso.datetime({ offset: true }),
});

export const completeRequestSchema = z.object({ status: z.enum(PAYMENT_STATUSES) });

/** One entry per invalid field, paths and messages only: request values never come back. */
function problemsOf(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join('.') || '(body)'}: ${issue.message}`);
}

type SessionRequest =
  | { ok: true; orderId: string; amountVnd: number; returnUrl: string; expiresAt: number }
  | { ok: false; problems: string[] };

export function parseSessionRequest(body: unknown, now: number): SessionRequest {
  const parsed = sessionRequestSchema.safeParse(body);
  if (!parsed.success) return { ok: false, problems: problemsOf(parsed.error) };
  const expiresAt = Date.parse(parsed.data.expires_at);
  if (expiresAt <= now || expiresAt > now + MAX_SESSION_LIFETIME_MS) {
    return { ok: false, problems: ['expires_at: must be in the future and at most 1 hour away'] };
  }
  return {
    ok: true,
    orderId: parsed.data.order_id.toLowerCase(),
    amountVnd: parsed.data.amount_vnd,
    returnUrl: parsed.data.return_url,
    expiresAt,
  };
}

export interface PaymentMockOptions {
  logger: Logger;
  metrics?: Metrics;
  version?: string;
  commit?: string;
  appEnv: string;
  chaosEnabled: boolean;
  chaosToken: string | undefined;
  secret: string;
  callbackUrl: string;
  callbackDelayMs: number;
  callbackTimeoutMs: number;
  callbackMaxAttempts: number;
  callbackBackoffBaseMs: number;
  callbackBackoffMaxMs: number;
  /** Random source for chaos rates; tests make it deterministic. */
  random?: () => number;
  /** Clock of sessions and signatures; tests move it to expire sessions. */
  now?: () => number;
}

export interface PaymentMock {
  app: Express;
  metrics: Metrics;
  paymentMetrics: PaymentMockMetrics;
  chaos: Chaos;
  sessions: SessionStore;
  callbacks: CallbackDispatcher;
}

function sendError(
  res: Response,
  status: number,
  error: string,
  message: string,
  problems?: string[],
): void {
  res
    .status(status)
    .json(problems === undefined ? { error, message } : { error, message, problems });
}

function sendPage(res: Response, status: number, html: string): void {
  res.setHeader('content-security-policy', CSP);
  res.status(status).type('html').send(html);
}

function sessionView(session: Session) {
  return {
    session_id: session.id,
    order_id: session.orderId,
    amount_vnd: session.amountVnd,
    status: 'open',
    pay_url: `/pay/${session.id}`,
    expires_at: new Date(session.expiresAt).toISOString(),
    created_at: new Date(session.createdAt).toISOString(),
  };
}

export function createPaymentMock(options: PaymentMockOptions): PaymentMock {
  const { logger } = options;
  const random = options.random ?? Math.random;
  const now = options.now ?? Date.now;
  const version = options.version ?? '0.0.0-dev';
  const metrics =
    options.metrics ?? createMetrics({ version, commit: options.commit ?? 'unknown' });
  const paymentMetrics = createPaymentMockMetrics(metrics.registry);
  const chaos = new Chaos({
    faults: PAYMENT_FAULTS,
    appEnv: options.appEnv,
    chaosEnabled: options.chaosEnabled,
    token: options.chaosToken,
    metrics,
    logger,
  });
  const sessions = new SessionStore({ now });
  const callbacks = new CallbackDispatcher({
    url: options.callbackUrl,
    secret: options.secret,
    version,
    delayMs: options.callbackDelayMs,
    timeoutMs: options.callbackTimeoutMs,
    maxAttempts: options.callbackMaxAttempts,
    backoffBaseMs: options.callbackBackoffBaseMs,
    backoffMaxMs: options.callbackBackoffMaxMs,
    chaos,
    metrics,
    logger,
    random,
    now,
  });

  /** Records the outcome and schedules its callback (BR-P06, BR-P10, BR-P54). */
  function complete(session: Session, status: PaymentStatus): CompleteResult {
    const result = sessions.complete(session, status);
    if (result.kind !== 'completed') return result;
    paymentMetrics.sessionsCompleted.inc({ status });
    const callback = callbacks.dispatch({
      sessionId: session.id,
      orderId: session.orderId,
      providerTxnId: result.providerTxnId,
      requestId: session.requestId,
      body: serializeCallback({
        provider_txn_id: result.providerTxnId,
        session_id: session.id,
        order_id: session.orderId,
        status,
        amount_vnd: session.amountVnd,
        completed_at: new Date(result.completedAt).toISOString(),
      }),
      onEnd: (end) => sessions.callbackEnded(session, end),
    });
    if (callback === 'dropped') {
      sessions.callbackEnded(session, 'dropped');
    } else {
      sessions.callbackScheduled(session);
    }
    logger.info(
      {
        event: 'payment.session.completed',
        order_id: session.orderId,
        session_id: session.id,
        provider_txn_id: result.providerTxnId,
        status,
        callback,
      },
      'payment.session.completed',
    );
    return result;
  }

  /** The page for a session that cannot be paid any more, or undefined while it is open. */
  function closedPage(session: Session): { status: number; kind: ErrorPageKind } | undefined {
    const state = sessions.state(session);
    if (state === 'open') return undefined;
    return state === 'expired'
      ? { status: 410, kind: 'expired' }
      : { status: 409, kind: 'already_completed' };
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(requestContext());
  app.use(httpTelemetry({ metrics, logger }));
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('cache-control', NO_STORE);
    next();
  });

  app.post('/sessions', express.json({ limit: '16kb' }), async (req, res) => {
    // Chaos acts before anything else, like an outage of the provider (BR-P51, BR-P52).
    const latency = chaos.value('payment_latency_ms');
    if (latency > 0) await sleep(latency);
    if (random() < chaos.value('payment_error_rate')) {
      sendError(res, 503, 'provider_unavailable', 'simulated provider error');
      return;
    }
    const request = parseSessionRequest(req.body, now());
    if (!request.ok) {
      sendError(res, 400, 'validation_failed', 'invalid session request', request.problems);
      return;
    }
    const result = sessions.open({
      orderId: request.orderId,
      amountVnd: request.amountVnd,
      returnUrl: request.returnUrl,
      expiresAt: request.expiresAt,
      // Checked by requestContext: the api's x-request-id, or a new id when it sent none.
      requestId: currentRequestId() ?? randomUUID(),
    });
    if (result.kind === 'conflict') {
      sendError(res, 409, 'session_conflict', 'order already has a session that cannot be reused');
      return;
    }
    const { session } = result;
    logger.info(
      {
        event: 'payment.session.created',
        order_id: session.orderId,
        session_id: session.id,
        amount_vnd: session.amountVnd,
        expires_at: new Date(session.expiresAt).toISOString(),
        reused: result.kind === 'reused',
      },
      'payment.session.created',
    );
    res.status(result.kind === 'created' ? 201 : 200).json(sessionView(session));
  });

  app.get('/pay/:session_id', (req, res) => {
    const requestId = currentRequestId() ?? '';
    const session = sessions.get(req.params.session_id);
    if (session === undefined) {
      sendPage(res, 404, errorPage('not_found', requestId, undefined));
      return;
    }
    const closed = closedPage(session);
    if (closed !== undefined) {
      sendPage(res, closed.status, errorPage(closed.kind, requestId, session));
      return;
    }
    sendPage(res, 200, paymentPage(session));
  });

  app.post(
    '/pay/:session_id',
    express.urlencoded({ extended: false, limit: '1kb' }),
    (req, res) => {
      const requestId = currentRequestId() ?? '';
      const session = sessions.get(req.params.session_id);
      if (session === undefined) {
        sendPage(res, 404, errorPage('not_found', requestId, undefined));
        return;
      }
      const parsed = completeRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        sendPage(res, 400, errorPage('invalid_request', requestId, session));
        return;
      }
      const result = complete(session, parsed.data.status);
      if (result.kind !== 'completed') {
        const closed = closedPage(session) ?? { status: 409, kind: 'already_completed' };
        sendPage(res, closed.status, errorPage(closed.kind, requestId, session));
        return;
      }
      // Post/Redirect/Get: the browser goes back to the shop at once; the callback comes later.
      res.redirect(303, session.returnUrl);
    },
  );

  app.post('/pay/:session_id/complete', express.json({ limit: '1kb' }), (req, res) => {
    const session = sessions.get(req.params.session_id);
    if (session === undefined) {
      sendError(res, 404, 'session_not_found', 'unknown session id');
      return;
    }
    const parsed = completeRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'validation_failed', 'invalid status', problemsOf(parsed.error));
      return;
    }
    const result = complete(session, parsed.data.status);
    if (result.kind === 'expired') {
      sendError(res, 410, 'session_expired', 'the session expired before it was completed');
      return;
    }
    if (result.kind === 'already_completed') {
      sendError(res, 409, 'session_already_completed', 'the session was already completed');
      return;
    }
    // Answers at once (BR-P07): the order may still be pending_payment until the callback lands.
    res.json({
      session_id: session.id,
      order_id: session.orderId,
      status: parsed.data.status,
      provider_txn_id: result.providerTxnId,
      completed_at: new Date(result.completedAt).toISOString(),
    });
  });

  app.use((_req: Request, res: Response) => {
    sendError(res, 404, 'not_found', 'no such route');
  });
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const { status, type } = err as { status?: unknown; type?: unknown };
    if (type === 'entity.parse.failed') {
      sendError(res, 400, 'validation_failed', 'invalid request body', ['(body): malformed JSON']);
      return;
    }
    if (typeof status === 'number' && status >= 400 && status < 500) {
      sendError(res, status, status === 413 ? 'payload_too_large' : 'bad_request', 'bad request');
      return;
    }
    logger.error({ err }, 'request failed');
    sendError(res, 500, 'internal_error', 'internal error');
  });

  return { app, metrics, paymentMetrics, chaos, sessions, callbacks };
}
