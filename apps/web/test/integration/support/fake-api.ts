// A stand-in for the api app port, for the server-side calls of web: GET /api/public/products/:id.
// It records every call with its x-request-id and can fail or slow down one product on demand.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeProduct {
  id: string;
  sku: string;
  name: string;
  price_vnd: number;
  image_path: string;
  available: number;
  flash_sale: {
    id: string;
    sale_price_vnd: number;
    starts_at: string;
    ends_at: string;
    per_order_limit: number;
  } | null;
  updated_at: string;
}

export interface RecordedCall {
  method: string;
  path: string;
  requestId: string | undefined;
}

export type Behaviour =
  { kind: 'ok' } | { kind: 'status'; status: number } | { kind: 'delay'; ms: number };

export class FakeApi {
  readonly products = new Map<string, FakeProduct>();
  readonly calls: RecordedCall[] = [];
  readonly behaviour = new Map<string, Behaviour>();
  #server: Server | undefined;
  url = '';

  async start(): Promise<void> {
    const server = createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://fake').pathname;
      const header = req.headers['x-request-id'];
      this.calls.push({
        method: req.method ?? 'GET',
        path,
        requestId: Array.isArray(header) ? header[0] : header,
      });
      const match = /^\/api\/public\/products\/([^/]+)$/.exec(path);
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(body));
      };
      if (req.method !== 'GET' || match === null) {
        send(404, { error: 'not_found', request_id: header });
        return;
      }
      const id = decodeURIComponent(match[1] ?? '');
      const behaviour = this.behaviour.get(id) ?? { kind: 'ok' };
      const answer = () => {
        const product = this.products.get(id);
        if (product === undefined) send(404, { error: 'product_not_found', request_id: header });
        else send(200, product);
      };
      if (behaviour.kind === 'status') {
        send(behaviour.status, { error: 'internal_error', request_id: header });
      } else if (behaviour.kind === 'delay') {
        setTimeout(answer, behaviour.ms);
      } else {
        answer();
      }
    });
    this.#server = server;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  /** Calls for one product page, i.e. what web really sent to the api. */
  callsFor(id: string): RecordedCall[] {
    return this.calls.filter((call) => call.path === `/api/public/products/${id}`);
  }

  async stop(): Promise<void> {
    const server = this.#server;
    if (server === undefined) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

export function fakeProduct(id: string, sku: string, price: number): FakeProduct {
  return {
    id,
    sku,
    name: `Test product ${sku}`,
    price_vnd: price,
    image_path: `/images/products/${sku.toLowerCase()}.svg`,
    available: 25,
    flash_sale: null,
    updated_at: new Date().toISOString(),
  };
}
