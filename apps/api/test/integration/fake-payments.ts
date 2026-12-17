// A stand-in for payment-mock's POST /sessions, so order tests control the gateway's behaviour.
import { closeServer, listen } from '@flashmart/telemetry';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';

export interface FakePayments {
  url: string;
  /** `ok` answers 201, `error` answers 503, `slow` answers 201 after `delayMs`. */
  mode: 'ok' | 'error' | 'slow';
  delayMs: number;
  requests: { body: Record<string, unknown>; requestId: string | undefined }[];
  close(): Promise<void>;
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let text = '';
    req.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
    req.on('end', () => resolve(JSON.parse(text) as Record<string, unknown>));
    req.on('error', reject);
  });
}

export async function startFakePayments(): Promise<FakePayments> {
  const fake: FakePayments = {
    url: '',
    mode: 'ok',
    delayMs: 0,
    requests: [],
    close: () => closeServer(server),
  };
  const server = createServer((req, res) => {
    void readJson(req).then(async (body) => {
      const requestId = req.headers['x-request-id'];
      fake.requests.push({
        body,
        requestId: typeof requestId === 'string' ? requestId : undefined,
      });
      if (fake.mode === 'slow') await new Promise((resolve) => setTimeout(resolve, fake.delayMs));
      if (fake.mode === 'error') {
        res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"unavailable"}');
        return;
      }
      const sessionId = randomUUID();
      res
        .writeHead(201, { 'content-type': 'application/json' })
        .end(JSON.stringify({ session_id: sessionId, pay_url: `/pay/${sessionId}` }));
    });
  });
  const { port } = await listen(server, 0, '127.0.0.1');
  fake.url = `http://127.0.0.1:${port}`;
  return fake;
}
