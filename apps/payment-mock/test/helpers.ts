import { closeServer, createLogger, createMetrics, listen } from '@flashmart/telemetry';
import { createServer } from 'node:http';
import { createPaymentMock, type PaymentMock, type PaymentMockOptions } from '../src/app.ts';

export const SECRET = 'payment-mock-test-secret-0123456789ab';
export const CHAOS_TOKEN = 'payment-mock-chaos-token';
export const silentLogger = createLogger({
  service: 'payment-mock',
  env: 'local',
  version: 'test',
  level: 'silent',
});

export interface ReceivedCallback {
  body: string;
  signature: string | undefined;
}

/** Stands in for POST /api/payments/callback; answers the queued statuses, then 200. */
export async function startFakeApi() {
  const received: ReceivedCallback[] = [];
  const statuses: number[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    req.on('end', () => {
      const signature = req.headers['x-signature'];
      received.push({ body, signature: typeof signature === 'string' ? signature : undefined });
      res.writeHead(statuses.shift() ?? 200, { 'content-type': 'application/json' });
      res.end('{"result":"processed"}');
    });
  });
  const { port } = await listen(server, 0, '127.0.0.1');
  return {
    url: `http://127.0.0.1:${port}/api/payments/callback`,
    received,
    statuses,
    close: () => closeServer(server),
  };
}

export interface RunningMock extends PaymentMock {
  url: string;
  close(): Promise<void>;
}

export async function startMock(overrides: Partial<PaymentMockOptions> = {}): Promise<RunningMock> {
  const mock = createPaymentMock({
    logger: silentLogger,
    metrics: createMetrics({ version: 'test', commit: 'test', defaultMetrics: false }),
    appEnv: 'local',
    chaosEnabled: true,
    chaosToken: CHAOS_TOKEN,
    secret: SECRET,
    callbackUrl: 'http://127.0.0.1:1/api/payments/callback',
    callbackTimeoutMs: 1_000,
    callbackMaxAttempts: 3,
    callbackRetryBaseMs: 10,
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

export async function createSession(
  url: string,
  body: Record<string, unknown> = {
    order_id: '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77',
    amount_vnd: 4_990_000,
    return_url: '/orders/6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77',
  },
): Promise<Response> {
  return fetch(`${url}/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function pay(url: string, payUrl: string, outcome: string): Promise<Response> {
  return fetch(`${url}${payUrl}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `outcome=${encodeURIComponent(outcome)}`,
    redirect: 'manual',
  });
}
