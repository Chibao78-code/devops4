import {
  closeServer,
  createLogger,
  createMetrics,
  listen,
  type Logger,
  type Metrics,
} from '@flashmart/telemetry';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import type { ProductPrice } from '../src/freshness.ts';

export const PRODUCT_A = '11111111-1111-4111-8111-111111111111';
export const PRODUCT_B = '22222222-2222-4222-8222-222222222222';

export interface FakeProduct extends ProductPrice {
  available: number;
  name: string;
}

export function product(id: string, price: number, extra: Partial<FakeProduct> = {}): FakeProduct {
  return {
    id,
    name: `product ${id.slice(0, 4)}`,
    price_vnd: price,
    available: 10,
    flash_sale: null,
    ...extra,
  };
}

export function sale(price: number, startsAt: string, endsAt = '2027-12-31T00:00:00.000Z') {
  return {
    sale_price_vnd: price,
    starts_at: startsAt,
    ends_at: endsAt,
    id: 'sale',
    per_order_limit: 2,
  };
}

/**
 * A fake api: GET /api/public/products and /api/public/products/:id from `products`, the same shape
 * as the real api. `status` forces an error answer; `requests` records the paths asked.
 */
export interface FakeApi {
  url: string;
  products: FakeProduct[];
  status: number | undefined;
  requests: string[];
  close(): Promise<void>;
}

export async function startFakeApi(products: FakeProduct[]): Promise<FakeApi> {
  const api: Partial<FakeApi> & { server?: Server } = { products, status: undefined, requests: [] };
  const server = createServer((req, res) => {
    const path = req.url ?? '/';
    api.requests?.push(path);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (api.status !== undefined) return send(api.status, { error: 'forced' });
    const list = api.products ?? [];
    if (path === '/api/public/products') return send(200, { products: list });
    const match = /^\/api\/public\/products\/([^/]+)$/.exec(path);
    const found = match === null ? undefined : list.find((p) => p.id === match[1]);
    return found === undefined ? send(404, { error: 'product_not_found' }) : send(200, found);
  });
  await listen(server, 0, '127.0.0.1');
  const { port } = server.address() as AddressInfo;
  api.url = `http://127.0.0.1:${port}`;
  api.close = () => closeServer(server);
  return api as FakeApi;
}

export function testMetrics(): Metrics {
  return createMetrics({ version: 'test', commit: 'test', defaultMetrics: false });
}

export interface MemoryLogger {
  logger: Logger;
  events(event: string): Record<string, unknown>[];
}

export function memoryLogger(): MemoryLogger {
  const lines: Record<string, unknown>[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, done) {
      for (const line of chunk.toString('utf8').split('\n')) {
        if (line.trim() !== '') lines.push(JSON.parse(line) as Record<string, unknown>);
      }
      done();
    },
  });
  const logger = createLogger({
    service: 'freshness-exporter',
    env: 'local',
    version: 'test',
    level: 'debug',
    destination,
  });
  return { logger, events: (event) => lines.filter((line) => line['event'] === event) };
}

/** The value of `name{labels}`, undefined when the series does not exist. */
export async function seriesValue(
  metrics: Metrics,
  name: string,
  labels: Record<string, string>,
): Promise<number | undefined> {
  const metric = metrics.registry.getSingleMetric(name);
  if (metric === undefined) throw new Error(`metric ${name} is not registered`);
  const { values } = await metric.get();
  return values.find((value) =>
    Object.entries(labels).every(
      ([key, expected]) => (value.labels as Record<string, unknown>)[key] === expected,
    ),
  )?.value;
}

/** A clock the test moves by hand. */
export function fakeClock(start = Date.parse('2027-01-05T09:00:00.000Z')) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}
