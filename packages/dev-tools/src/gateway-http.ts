// HTTP side of the gateway checks: a sender that writes paths exactly as given (fetch would normalise
// `..` and `%xx`), and a stub web upstream that records what the gateway forwards to it.
import http, { type IncomingMessage, type Server } from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import {
  STUB_HEADER,
  type GatewayRequest,
  type GatewayResponse,
  type SeenRequest,
  type Send,
} from './gateway-checks.ts';

export interface SenderOptions {
  gatewayUrl: string;
  metricsUrl: string;
  adminUrl: string;
  timeoutMs?: number;
}

export function createSender(options: SenderOptions): Send {
  const bases: Record<GatewayRequest['target'], URL> = {
    gateway: new URL(options.gatewayUrl),
    metrics: new URL(options.metricsUrl),
    admin: new URL(options.adminUrl),
  };
  const timeoutMs = options.timeoutMs ?? 5_000;
  return (request) => sendRaw(bases[request.target], request, timeoutMs);
}

function sendRaw(base: URL, request: GatewayRequest, timeoutMs: number): Promise<GatewayResponse> {
  const client = base.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(
      {
        protocol: base.protocol,
        // URL keeps the brackets of an IPv6 literal; node:http wants the bare address.
        hostname: base.hostname.replace(/^\[(.*)\]$/, '$1'),
        port: base.port === '' ? undefined : Number(base.port),
        method: request.method,
        path: request.path,
        headers: request.headers ?? {},
        // One connection per request, so no keep-alive socket outlives the run.
        agent: false,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error(`no answer within ${timeoutMs} ms`)));
    req.on('error', reject);
    req.end(request.body);
  });
}

export interface StubWeb {
  /** Every request received so far, oldest first. */
  seen: () => SeenRequest[];
  address: AddressInfo;
  close: () => Promise<void>;
}

/**
 * Stand-in for web while apps/web is not available: answers 200 with the STUB_HEADER and records each
 * request, so the checks can see the routing and the headers an upstream receives.
 */
export function startStubWeb(host: string, port: number): Promise<StubWeb> {
  const seen: SeenRequest[] = [];
  const server: Server = http.createServer((req: IncomingMessage, res) => {
    seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers });
    req.resume();
    req.on('end', () => {
      res.writeHead(200, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        [STUB_HEADER]: 'web',
      });
      res.end('{"stub":"web"}');
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve({
        seen: () => [...seen],
        address: server.address() as AddressInfo,
        close: () =>
          new Promise((done, fail) => {
            server.close((err) => (err ? fail(err) : done()));
            server.closeAllConnections();
          }),
      });
    });
  });
}
