import {
  closeServer,
  createLogger,
  createMetrics,
  listen,
  type Logger,
  type Metrics,
} from '@flashmart/telemetry';
import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPaymentMock, type PaymentMock, type PaymentMockOptions } from '../src/app.ts';

export const SECRET = 'payment-mock-test-secret-0123456789ab';
/** 32 characters, as in AC-S1-05-13. */
export const CHAOS_TOKEN = 'payment-mock-chaos-token-0123456';
export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const TXN_ID = /^txn_[0-9a-f]{32}$/;
/** The six PaymentCallback fields in contract order (spec section 4.1). */
export const CALLBACK_FIELDS = [
  'provider_txn_id',
  'session_id',
  'order_id',
  'status',
  'amount_vnd',
  'completed_at',
];

export const silentLogger = createLogger({
  service: 'payment-mock',
  env: 'local',
  version: 'test',
  level: 'silent',
});

export interface MemoryLogger {
  logger: Logger;
  lines(): Record<string, unknown>[];
  /** Lines whose `event` field is `event`. */
  events(event: string): Record<string, unknown>[];
}

export function memoryLogger(): MemoryLogger {
  const written: string[] = [];
  const logger = createLogger({
    service: 'payment-mock',
    env: 'local',
    version: 'test',
    level: 'info',
    destination: { write: (line: string) => written.push(line) },
  });
  const lines = () => written.map((line) => JSON.parse(line) as Record<string, unknown>);
  return {
    logger,
    lines,
    events: (event) => lines().filter((line) => line['event'] === event),
  };
}

/** The signature the api expects (BR-P21), computed here independently of src/callbacks.ts. */
export function expectedSignature(timestamp: string, body: string, secret = SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

export interface ReceivedCallback {
  body: string;
  timestamp: string | undefined;
  signature: string | undefined;
  attempt: string | undefined;
  requestId: string | undefined;
  userAgent: string | undefined;
  contentType: string | undefined;
  /** Date.now() when the request arrived. */
  at: number;
}

/**
 * How the fake api answers one request: a status code, a status after a delay, `hang` (never
 * answers, so the attempt times out) or `reset` (closes the connection, a network error).
 */
export type FakeAnswer = number | { status: number; delayMs: number } | 'hang' | 'reset';

export interface FakeApi {
  url: string;
  received: ReceivedCallback[];
  /** Answers for the next requests, in order; afterwards `fallback`. */
  answers: FakeAnswer[];
  fallback: FakeAnswer;
  reset(): void;
  close(): Promise<void>;
}

function header(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name];
  return typeof value === 'string' ? value : undefined;
}

/** Stands in for POST /api/payments/callback and records every request it gets. */
export async function startFakeApi(): Promise<FakeApi> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      fake.received.push({
        body: Buffer.concat(chunks).toString('utf8'),
        timestamp: header(req.headers, 'x-timestamp'),
        signature: header(req.headers, 'x-signature'),
        attempt: header(req.headers, 'x-callback-attempt'),
        requestId: header(req.headers, 'x-request-id'),
        userAgent: header(req.headers, 'user-agent'),
        contentType: header(req.headers, 'content-type'),
        at: Date.now(),
      });
      const answer = fake.answers.shift() ?? fake.fallback;
      if (answer === 'hang') return;
      if (answer === 'reset') {
        req.socket.destroy();
        return;
      }
      const { status, delayMs } =
        typeof answer === 'number' ? { status: answer, delayMs: 0 } : answer;
      setTimeout(() => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end('{"result":"processed"}');
      }, delayMs);
    });
  });
  const { port } = await listen(server, 0, '127.0.0.1');
  const fake: FakeApi = {
    url: `http://127.0.0.1:${port}/api/payments/callback`,
    received: [],
    answers: [],
    fallback: 200,
    reset() {
      fake.received.length = 0;
      fake.answers.length = 0;
      fake.fallback = 200;
    },
    async close() {
      // Requests left hanging on purpose would keep the server open.
      server.closeAllConnections();
      await closeServer(server);
    },
  };
  return fake;
}

/** Polls `condition` until it holds; fails after `timeoutMs`. */
export async function waitFor(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`condition not met within ${timeoutMs} ms`);
    await sleep(5);
  }
}

/** Value of the first series of `name` whose labels include `labels`. Histograms: `<name>_count`. */
export async function seriesValue(
  metrics: Metrics,
  name: string,
  labels: Record<string, string> = {},
): Promise<number | undefined> {
  const metric =
    metrics.registry.getSingleMetric(name) ??
    metrics.registry.getSingleMetric(name.replace(/_(count|sum|bucket)$/, ''));
  if (metric === undefined) throw new Error(`metric ${name} is not registered`);
  const { values } = await metric.get();
  return values.find((value) => {
    const metricName = (value as { metricName?: string }).metricName;
    if (metricName !== undefined && metricName !== name) return false;
    const actual = value.labels as Record<string, unknown>;
    return Object.entries(labels).every(([key, expected]) => String(actual[key]) === expected);
  })?.value;
}

export interface RunningMock extends PaymentMock {
  url: string;
  close(): Promise<void>;
}

/** payment-mock on a free port. Callbacks go nowhere unless `callbackUrl` is given. */
export async function startMock(overrides: Partial<PaymentMockOptions> = {}): Promise<RunningMock> {
  const mock = createPaymentMock({
    logger: silentLogger,
    metrics: createMetrics({ version: 'test', commit: 'test', defaultMetrics: false }),
    version: 'test',
    appEnv: 'local',
    chaosEnabled: true,
    chaosToken: CHAOS_TOKEN,
    secret: SECRET,
    callbackUrl: 'http://127.0.0.1:1/api/payments/callback',
    callbackDelayMs: 0,
    callbackTimeoutMs: 1_000,
    callbackMaxAttempts: 3,
    callbackBackoffBaseMs: 10,
    callbackBackoffMaxMs: 1_000,
    ...overrides,
  });
  const server = createServer(mock.app);
  const { port } = await listen(server, 0, '127.0.0.1');
  return {
    ...mock,
    url: `http://127.0.0.1:${port}`,
    async close() {
      await mock.callbacks.close();
      await closeServer(server);
    },
  };
}

/** A valid POST /sessions body for a new order, expiring in 15 minutes like an order. */
export function sessionRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const orderId = randomUUID();
  return {
    order_id: orderId,
    amount_vnd: 1_990_000,
    return_url: `/orders/${orderId}`,
    expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
    ...overrides,
  };
}

export function createSession(
  url: string,
  body: unknown = sessionRequest(),
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${url}/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

export interface SessionBody {
  session_id: string;
  order_id: string;
  amount_vnd: number;
  status: string;
  pay_url: string;
  expires_at: string;
  created_at: string;
}

/** Creates a session and returns its body; fails unless payment-mock answers 201. */
export async function newSession(
  url: string,
  body: Record<string, unknown> = sessionRequest(),
  headers: Record<string, string> = {},
): Promise<SessionBody> {
  const res = await createSession(url, body, headers);
  if (res.status !== 201) throw new Error(`POST /sessions answered ${res.status}`);
  return (await res.json()) as SessionBody;
}

/** The payment page's form (spec section 3.4). */
export function submitForm(
  url: string,
  sessionId: string,
  body: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${url}/pay/${sessionId}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body,
    redirect: 'manual',
  });
}

/** The endpoint k6 uses (POST /pay/{session_id}/complete). */
export function completeSession(
  url: string,
  sessionId: string,
  body: unknown = { status: 'succeeded' },
): Promise<Response> {
  return fetch(`${url}/pay/${sessionId}/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}
