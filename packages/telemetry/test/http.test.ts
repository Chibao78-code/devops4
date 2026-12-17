import assert from 'node:assert/strict';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { currentRequestId } from '../src/context.ts';
import {
  httpTelemetry,
  methodLabel,
  requestContext,
  routeLabel,
  type RoutedRequest,
} from '../src/http.ts';
import { closeServer } from '../src/internal-server.ts';
import { memoryLogger, seriesValue, testMetrics } from './helpers.ts';

type Middleware = (req: RoutedRequest, res: ServerResponse, next: (err?: unknown) => void) => void;

const { logger, lines } = memoryLogger();
const metrics = testMetrics();
const seenInBodyEnd: (string | undefined)[] = [];

/** A tiny stand-in for Express: runs the middleware in order, then the handler. */
function chain(
  middlewares: Middleware[],
  handler: (req: RoutedRequest, res: ServerResponse) => void,
) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    const run = (index: number): void => {
      const middleware = middlewares[index];
      if (middleware === undefined) {
        handler(req, res);
        return;
      }
      middleware(req, res, () => run(index + 1));
    };
    run(0);
  };
}

const server = createServer(
  chain([requestContext(), httpTelemetry({ metrics, logger })], (req, res) => {
    if (req.url === '/api/orders/123' && req.method === 'GET') {
      req.route = { path: '/api/orders/:id' };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    } else if (req.url === '/body' && req.method === 'POST') {
      req.route = { path: '/body' };
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        seenInBodyEnd.push(currentRequestId());
        logger.info({ size: body.length }, 'body read');
        res.writeHead(204).end();
      });
    } else if (req.url === '/boom') {
      req.route = { path: '/boom' };
      res.writeHead(503).end();
    } else {
      res.writeHead(404).end();
    }
  }),
);
let port = 0;

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
after(() => closeServer(server));

function send(
  path: string,
  options: { method?: string; headers?: Record<string, string>; delayedBody?: string } = {},
): Promise<{ status: number; headers: IncomingMessage['headers'] }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method: options.method ?? 'GET', headers: options.headers },
      (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
      },
    );
    req.on('error', reject);
    if (options.delayedBody === undefined) {
      req.end();
      return;
    }
    const body = options.delayedBody;
    req.setHeader('content-length', Buffer.byteLength(body));
    req.flushHeaders();
    // The body arrives in a later TCP packet, so the parser emits it outside the request context.
    setTimeout(() => req.end(body), 50);
  });
}

describe('requestContext', () => {
  it('echoes a safe incoming x-request-id', async () => {
    const res = await send('/api/orders/123', { headers: { 'x-request-id': 'from-caddy-1' } });
    assert.equal(res.headers['x-request-id'], 'from-caddy-1');
  });

  it('creates an id when the request has none', async () => {
    const res = await send('/api/orders/123');
    assert.match(String(res.headers['x-request-id']), /^[0-9a-f-]{36}$/);
  });

  it('keeps the context after a body that arrives late', async () => {
    await send('/body', {
      method: 'POST',
      headers: { 'x-request-id': 'slow-body' },
      delayedBody: 'hello',
    });
    assert.deepEqual(seenInBodyEnd, ['slow-body']);
    const bodyLog = lines().find((line) => line['msg'] === 'body read');
    assert.equal(bodyLog?.['request_id'], 'slow-body');
  });
});

describe('httpTelemetry', () => {
  it('records duration by route template, never by real URL', async () => {
    await send('/api/orders/123');
    assert.ok(
      ((await seriesValue(metrics, 'http_server_request_duration_seconds_count', {
        method: 'GET',
        route: '/api/orders/:id',
        status_code: '200',
      })) ?? 0) >= 1,
    );
    const text = await metrics.registry.metrics();
    assert.ok(!text.includes('/api/orders/123'));
  });

  it('labels unknown paths as unmatched', async () => {
    await send('/no/such/path/42');
    assert.equal(
      await seriesValue(metrics, 'http_server_request_duration_seconds_count', {
        route: 'unmatched',
        status_code: '404',
      }),
      1,
    );
  });

  it('writes one access log line with request_id and http fields', async () => {
    await send('/api/orders/123', { headers: { 'x-request-id': 'access-log-1' } });
    const entries = lines().filter((line) => line['request_id'] === 'access-log-1');
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.['msg'], 'request completed');
    assert.equal(entries[0]?.['level'], 'info');
    const http = entries[0]?.['http'] as Record<string, unknown>;
    assert.equal(http['method'], 'GET');
    assert.equal(http['route'], '/api/orders/:id');
    assert.equal(http['status_code'], 200);
    assert.equal(typeof http['duration_ms'], 'number');
  });

  it('logs 5xx responses at error level', async () => {
    await send('/boom', { headers: { 'x-request-id': 'boom-1' } });
    const entry = lines().find((line) => line['request_id'] === 'boom-1');
    assert.equal(entry?.['level'], 'error');
  });

  it('brings active requests back to zero', async () => {
    await Promise.all([send('/api/orders/123'), send('/boom'), send('/x')]);
    assert.equal(await seriesValue(metrics, 'http_server_active_requests'), 0);
  });
});

describe('labels', () => {
  it('normalises methods to a fixed set', () => {
    assert.equal(methodLabel('get'), 'GET');
    assert.equal(methodLabel('PROPFIND'), 'OTHER');
    assert.equal(methodLabel(undefined), 'OTHER');
  });

  it('joins the router base path and the route path', () => {
    const req = { baseUrl: '/api/public', route: { path: '/products/:id' } } as RoutedRequest;
    assert.equal(routeLabel(req), '/api/public/products/:id');
    assert.equal(routeLabel({} as RoutedRequest), 'unmatched');
  });
});
