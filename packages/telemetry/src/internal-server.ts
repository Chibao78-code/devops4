// The internal port of a service (94xx): /metrics, /healthz, /readyz and /internal/chaos.
// It is separate from the app port so Caddy and CloudFront never route to it (architecture.md 7.5).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Chaos } from './chaos.ts';
import type { Health } from './health.ts';
import type { Logger } from './logger.ts';
import type { Metrics } from './metrics.ts';

export interface InternalServerOptions {
  metrics: Metrics;
  health: Health;
  logger: Logger;
  chaos?: Chaos;
  /**
   * Extra endpoints of one service by exact path, e.g. `/internal/revalidate` of web. They are
   * checked after the endpoints above; a route gets every method and answers by itself.
   */
  routes?: Record<string, InternalRoute>;
}

export type InternalRoute = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

const MAX_CHAOS_BODY_BYTES = 16 * 1024;

export function createInternalServer(options: InternalServerOptions): Server {
  return createServer((req, res) => {
    handle(options, req, res).catch((err: unknown) => {
      options.logger.error({ err }, 'internal endpoint failed');
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'internal_error' });
      } else {
        res.destroy();
      }
    });
  });
}

async function handle(
  { metrics, health, chaos, routes }: InternalServerOptions,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const path = new URL(req.url ?? '/', 'http://internal').pathname;

  if (path === '/metrics' && req.method === 'GET') {
    const body = await metrics.registry.metrics();
    res.writeHead(200, {
      'content-type': metrics.registry.contentType,
      'cache-control': 'no-store',
    });
    res.end(body);
    return;
  }
  if (path === '/healthz' && req.method === 'GET') {
    sendJson(res, 200, { status: 'ok' });
    return;
  }
  if (path === '/readyz' && req.method === 'GET') {
    const report = await health.readiness();
    sendJson(res, report.ready ? 200 : 503, { status: report.ready ? 'ok' : 'fail', ...report });
    return;
  }
  if (path === '/internal/chaos' && chaos?.enabled) {
    await handleChaos(chaos, req, res);
    return;
  }
  const route = routes !== undefined && Object.hasOwn(routes, path) ? routes[path] : undefined;
  if (route !== undefined) {
    await route(req, res);
    return;
  }
  sendJson(res, 404, { error: 'not_found' });
}

async function handleChaos(chaos: Chaos, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const authorization = req.headers.authorization;
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
  if (!chaos.authorize(token)) {
    sendJson(res, 401, { error: 'unauthorized' });
    return;
  }
  if (req.method === 'GET') {
    sendJson(res, 200, { faults: chaos.snapshot() });
    return;
  }
  if (req.method === 'DELETE') {
    chaos.reset();
    sendJson(res, 200, { faults: chaos.snapshot() });
    return;
  }
  if (req.method !== 'PUT') {
    sendJson(res, 405, { error: 'method_not_allowed' });
    return;
  }

  let changes: unknown;
  try {
    changes = JSON.parse(await readBody(req, MAX_CHAOS_BODY_BYTES));
  } catch {
    sendJson(res, 400, { error: 'invalid_json' });
    return;
  }
  if (typeof changes !== 'object' || changes === null || Array.isArray(changes)) {
    sendJson(res, 400, { error: 'expected an object of fault values' });
    return;
  }
  const result = chaos.update(changes as Record<string, unknown>);
  if (!result.ok) {
    sendJson(res, 400, { error: 'invalid_faults', problems: result.problems });
    return;
  }
  sendJson(res, 200, { faults: chaos.snapshot() });
}

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** Starts listening and resolves with the bound address (port 0 picks a free port, used in tests). */
export function listen(server: Server, port: number, host: string): Promise<AddressInfo> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server.address() as AddressInfo);
    });
  });
}

/** Stops accepting connections and resolves once every open connection has ended. */
export function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeIdleConnections();
  });
}
