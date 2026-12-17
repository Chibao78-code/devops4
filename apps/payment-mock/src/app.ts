// payment-mock: a simulated payment gateway (architecture.md sections 5.2, 5.3, 8).
//   POST /sessions          called by the api on the internal network (Caddy does not route it)
//   GET  /pay/:sessionId    payment page; Caddy routes /pay/* to this service (S1-10)
//   POST /pay/:sessionId    outcome=success|failure: answers 303 to the return URL and sends the
//                           signed callback to the api in the background
import {
  Chaos,
  createMetrics,
  httpTelemetry,
  requestContext,
  type Logger,
  type Metrics,
} from '@flashmart/telemetry';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { CallbackDispatcher } from './callbacks.ts';
import { PAYMENT_FAULTS } from './faults.ts';
import { notFoundPage, paymentPage, resultPage } from './page.ts';
import { SessionStore } from './sessions.ts';

const NO_STORE = 'private, no-store';
const CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'";

/** A same-origin path: starts with one slash, so it can never redirect to another site. */
const returnPath = z.string().regex(/^\/(?![/\\])[\w\-./~%]*$/);

export const sessionRequestSchema = z.object({
  order_id: z.guid(),
  amount_vnd: z.number().int().positive(),
  return_url: returnPath,
});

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
  callbackTimeoutMs: number;
  callbackMaxAttempts: number;
  callbackRetryBaseMs: number;
  /** Random source for chaos rates; tests make it deterministic. */
  random?: () => number;
}

export interface PaymentMock {
  app: Express;
  metrics: Metrics;
  chaos: Chaos;
  sessions: SessionStore;
  callbacks: CallbackDispatcher;
}

export function createPaymentMock(options: PaymentMockOptions): PaymentMock {
  const { logger } = options;
  const random = options.random ?? Math.random;
  const metrics =
    options.metrics ??
    createMetrics({ version: options.version ?? '0.0.0-dev', commit: options.commit ?? 'unknown' });
  const chaos = new Chaos({
    faults: PAYMENT_FAULTS,
    appEnv: options.appEnv,
    chaosEnabled: options.chaosEnabled,
    token: options.chaosToken,
    metrics,
    logger,
  });
  const sessions = new SessionStore();
  const callbacks = new CallbackDispatcher({
    url: options.callbackUrl,
    secret: options.secret,
    timeoutMs: options.callbackTimeoutMs,
    maxAttempts: options.callbackMaxAttempts,
    retryBaseMs: options.callbackRetryBaseMs,
    chaos,
    metrics,
    logger,
    random,
  });

  const app = express();
  app.disable('x-powered-by');
  app.use(requestContext());
  app.use(httpTelemetry({ metrics, logger }));

  app.post('/sessions', express.json({ limit: '16kb' }), async (req, res) => {
    res.setHeader('cache-control', NO_STORE);
    const latency = chaos.value('payment_latency_ms');
    if (latency > 0) await sleep(latency);
    if (random() < chaos.value('payment_error_rate')) {
      logger.warn({ event: 'payment.session.chaos_error' }, 'session refused (chaos)');
      res.status(503).json({ error: 'gateway_unavailable' });
      return;
    }
    const parsed = sessionRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_session_request' });
      return;
    }
    const session = sessions.create({
      orderId: parsed.data.order_id.toLowerCase(),
      amountVnd: parsed.data.amount_vnd,
      returnUrl: parsed.data.return_url,
    });
    logger.info(
      {
        event: 'payment.session.created',
        session_id: session.id,
        order_id: session.orderId,
        amount_vnd: session.amountVnd,
      },
      'payment session created',
    );
    res.status(201).json({ session_id: session.id, pay_url: `/pay/${session.id}` });
  });

  app.get('/pay/:sessionId', (req, res) => {
    res.setHeader('cache-control', NO_STORE);
    res.setHeader('content-security-policy', CSP);
    const session = sessions.get(req.params.sessionId);
    if (session === undefined) {
      res.status(404).type('html').send(notFoundPage());
      return;
    }
    res.type('html').send(session.status === 'open' ? paymentPage(session) : resultPage(session));
  });

  app.post('/pay/:sessionId', express.urlencoded({ extended: false, limit: '1kb' }), (req, res) => {
    res.setHeader('cache-control', NO_STORE);
    res.setHeader('content-security-policy', CSP);
    const session = sessions.get(req.params.sessionId);
    if (session === undefined) {
      res.status(404).type('html').send(notFoundPage());
      return;
    }
    if (session.status !== 'open') {
      res.status(409).type('html').send(resultPage(session));
      return;
    }
    const outcome = (req.body as Record<string, unknown> | undefined)?.['outcome'];
    if (outcome !== 'success' && outcome !== 'failure') {
      res.status(400).json({ error: 'invalid_outcome' });
      return;
    }
    session.status = outcome === 'success' ? 'succeeded' : 'failed';
    session.providerTxnId = `pm_${randomUUID()}`;
    logger.info(
      {
        event: 'payment.completed',
        session_id: session.id,
        order_id: session.orderId,
        provider_txn_id: session.providerTxnId,
        status: session.status,
      },
      'payment completed',
    );
    callbacks.dispatch({
      provider_txn_id: session.providerTxnId,
      session_id: session.id,
      order_id: session.orderId,
      amount_vnd: session.amountVnd,
      status: session.status,
      occurred_at: new Date().toISOString(),
    });
    res.redirect(303, session.returnUrl);
  });

  app.use((_req: Request, res: Response) => {
    res.setHeader('cache-control', 'no-store');
    res.status(404).json({ error: 'not_found' });
  });
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const status = (err as { status?: unknown }).status;
    res.setHeader('cache-control', 'no-store');
    if (typeof status === 'number' && status >= 400 && status < 500) {
      res.status(status).json({ error: 'bad_request' });
      return;
    }
    logger.error({ err }, 'request failed');
    res.status(500).json({ error: 'internal_error' });
  });

  return { app, metrics, chaos, sessions, callbacks };
}
