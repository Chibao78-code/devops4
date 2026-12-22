// Compares what the CDN serves with the origin api, every few seconds (plan S5-11, architecture.md 5.5).
// The api is read directly (staging-internal, port 4000) and through the CDN; when the prices differ,
// flashmart_cdn_stale_seconds{object} counts the seconds since the difference was first seen.
import {
  Gauge,
  instrumentedFetch,
  type Logger,
  type Metrics,
  type Registry,
} from '@flashmart/telemetry';
import { z } from 'zod';

/** The fixed values of label `object`: never an id (architecture.md section 7.1). */
export const OBJECTS = ['product_list', 'product_flash'] as const;
export type FreshnessObject = (typeof OBJECTS)[number];

export const PRODUCT_LIST_PATH = '/api/public/products';
export const productPath = (id: string) => `/api/public/products/${encodeURIComponent(id)}`;

const flashSaleSchema = z
  .object({ sale_price_vnd: z.number(), starts_at: z.string(), ends_at: z.string() })
  .nullable();
const productSchema = z.object({
  id: z.string(),
  price_vnd: z.number(),
  flash_sale: flashSaleSchema,
});
const listSchema = z.object({ products: z.array(productSchema) });

export type ProductPrice = z.output<typeof productSchema>;

/**
 * What a buyer pays for one product: list price and flash sale. Stock is left out on purpose: orders
 * change it all day without an invalidation (architecture.md section 6), so it is expected to lag.
 */
export function priceOf(product: ProductPrice): string {
  const sale = product.flash_sale;
  const salePart =
    sale === null ? 'no_sale' : `${sale.sale_price_vnd}@${sale.starts_at}..${sale.ends_at}`;
  return `${product.id}=${product.price_vnd};${salePart}`;
}

/** The prices of a whole list, independent of its order. */
export function listPrices(products: ProductPrice[]): string {
  return products.map(priceOf).sort().join('|');
}

/**
 * The product of object `product_flash` when none is configured: the running or next flash sale
 * (the list holds only sales that have not ended; the earliest start is the running one), otherwise
 * the first product.
 */
export function flashProductId(products: ProductPrice[]): string | undefined {
  let best: ProductPrice | undefined;
  let bestStart = Number.POSITIVE_INFINITY;
  for (const product of products) {
    if (product.flash_sale === null) continue;
    const start = Date.parse(product.flash_sale.starts_at);
    if (start < bestStart) {
      best = product;
      bestStart = start;
    }
  }
  return (best ?? products[0])?.id;
}

export function createFreshnessMetrics(registry: Registry) {
  const registers = [registry];
  const staleSeconds = new Gauge({
    name: 'flashmart_cdn_stale_seconds',
    help: 'Seconds since the CDN copy of the object was first seen to differ from the origin; 0 while they agree.',
    labelNames: ['object'],
    registers,
  });
  const probeSuccess = new Gauge({
    name: 'flashmart_cdn_probe_success',
    help: '1 when the last comparison read both the CDN and the origin copy of the object, 0 otherwise.',
    labelNames: ['object'],
    registers,
  });
  // Every object has both series from the start; probe_success stays 0 until the first comparison.
  for (const object of OBJECTS) {
    staleSeconds.set({ object }, 0);
    probeSuccess.set({ object }, 0);
  }
  return { staleSeconds, probeSuccess };
}

export interface FreshnessOptions {
  metrics: Metrics;
  logger: Logger;
  cdnBaseUrl: string;
  originBaseUrl: string;
  intervalMs: number;
  timeoutMs: number;
  /** Fixed product of `product_flash`; unset: chosen from the origin list each round. */
  productId?: string | undefined;
  now?: () => number;
}

interface ObjectState {
  /** When the CDN copy was first seen to differ, epoch ms; null while it agrees. */
  differentSince: number | null;
  failing: boolean;
  /** product_flash only: the product compared, so a new choice starts a new measurement. */
  productId?: string;
}

type Side = 'cdn' | 'origin';

export class FreshnessExporter {
  readonly #options: FreshnessOptions;
  readonly #gauges: ReturnType<typeof createFreshnessMetrics>;
  readonly #now: () => number;
  readonly #state = new Map<FreshnessObject, ObjectState>(
    OBJECTS.map((object) => [object, { differentSince: null, failing: false }]),
  );
  #timer: NodeJS.Timeout | undefined;
  #round: Promise<void> | undefined;
  #stopped = false;
  #lastRoundAt: number | undefined;

  constructor(options: FreshnessOptions) {
    this.#options = options;
    this.#gauges = createFreshnessMetrics(options.metrics.registry);
    this.#now = options.now ?? Date.now;
  }

  /** Runs a comparison now and then every interval, never two at once. */
  start(): void {
    this.#stopped = false;
    const loop = () => {
      this.#round = this.runOnce().finally(() => {
        this.#round = undefined;
        if (!this.#stopped) this.#timer = setTimeout(loop, this.#options.intervalMs);
      });
    };
    loop();
  }

  /** Stops the loop and waits for a running comparison (graceful shutdown, architecture.md 7.6). */
  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#timer);
    await this.#round;
  }

  /** Readiness: a comparison finished within the last three intervals (the loop is not stuck). */
  checkRecent(): Promise<void> {
    const last = this.#lastRoundAt;
    if (last === undefined) return Promise.reject(new Error('no comparison finished yet'));
    const maxAgeMs = 3 * this.#options.intervalMs + this.#options.timeoutMs;
    if (this.#now() - last > maxAgeMs) {
      return Promise.reject(new Error(`last comparison ${this.#now() - last} ms ago`));
    }
    return Promise.resolve();
  }

  /** One comparison of every object. Never throws: failures become probe_success 0 and a log line. */
  async runOnce(): Promise<void> {
    const origin = await this.#compare(
      'product_list',
      PRODUCT_LIST_PATH,
      'get_product_list',
      listSchema,
      (list) => listPrices(list.products),
    );
    const state = this.#stateOf('product_flash');
    const id =
      this.#options.productId ??
      (origin === undefined ? state.productId : flashProductId(origin.products));
    if (id === undefined) {
      this.#failed('product_flash', 'origin', new Error('no product to compare'));
    } else {
      if (state.productId !== id) {
        state.productId = id;
        state.differentSince = null;
      }
      await this.#compare('product_flash', productPath(id), 'get_product', productSchema, priceOf);
    }
    this.#lastRoundAt = this.#now();
  }

  /** Reads both copies and updates the gauges; returns the origin copy when it could be read. */
  async #compare<T>(
    object: FreshnessObject,
    path: string,
    operation: string,
    schema: z.ZodType<T>,
    fingerprint: (value: T) => string,
  ): Promise<T | undefined> {
    const [origin, cdn] = await Promise.allSettled([
      this.#read('origin', operation, path, schema),
      this.#read('cdn', operation, path, schema),
    ]);
    if (origin.status === 'rejected') {
      this.#failed(object, 'origin', origin.reason);
      return undefined;
    }
    if (cdn.status === 'rejected') {
      this.#failed(object, 'cdn', cdn.reason);
      return origin.value;
    }

    const state = this.#stateOf(object);
    const now = this.#now();
    if (state.failing) {
      state.failing = false;
      this.#options.logger.info(
        { event: 'freshness.probe_recovered', object },
        'freshness.probe_recovered',
      );
    }
    this.#gauges.probeSuccess.set({ object }, 1);
    if (fingerprint(origin.value) === fingerprint(cdn.value)) {
      if (state.differentSince !== null) {
        this.#options.logger.info(
          { event: 'freshness.fresh', object, stale_seconds: (now - state.differentSince) / 1000 },
          'freshness.fresh',
        );
      }
      state.differentSince = null;
    } else if (state.differentSince === null) {
      state.differentSince = now;
      this.#options.logger.info({ event: 'freshness.stale', object }, 'freshness.stale');
    }
    this.#updateStale(object, now);
    return origin.value;
  }

  async #read<T>(side: Side, operation: string, path: string, schema: z.ZodType<T>): Promise<T> {
    const base = side === 'cdn' ? this.#options.cdnBaseUrl : this.#options.originBaseUrl;
    const response = await instrumentedFetch(
      this.#options.metrics,
      { target: side, operation, timeoutMs: this.#options.timeoutMs },
      `${base}${path}`,
      { headers: { accept: 'application/json' } },
    );
    if (!response.ok) throw new Error(`status ${response.status}`);
    return schema.parse(JSON.parse(response.body));
  }

  /**
   * A copy could not be read. probe_success drops to 0; a difference already seen keeps counting,
   * since nothing showed that it ended. The first failure in a row is logged, not every round.
   */
  #failed(object: FreshnessObject, side: Side, reason: unknown): void {
    const state = this.#stateOf(object);
    this.#gauges.probeSuccess.set({ object }, 0);
    this.#updateStale(object, this.#now());
    if (state.failing) return;
    state.failing = true;
    const err = reason instanceof Error ? reason : new Error(String(reason));
    this.#options.logger.warn(
      { event: 'freshness.probe_failed', object, side, err },
      'freshness.probe_failed',
    );
  }

  #updateStale(object: FreshnessObject, now: number): void {
    const since = this.#stateOf(object).differentSince;
    this.#gauges.staleSeconds.set({ object }, since === null ? 0 : (now - since) / 1000);
  }

  #stateOf(object: FreshnessObject): ObjectState {
    const state = this.#state.get(object);
    if (state === undefined) throw new Error(`unknown object ${object}`);
    return state;
  }
}
