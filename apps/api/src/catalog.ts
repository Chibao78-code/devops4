// Product reads (architecture.md section 5.1). A product is cached in Redis under product:{id} for
// 60 seconds (cache-aside): read Redis, on a miss read PostgreSQL and write the result back.
// Stock shown here may be stale; POST /api/orders always checks stock again in the database.
import type { Logger } from '@flashmart/telemetry';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Database } from './db/client.ts';
import { flashSales, inventory, products } from './db/schema.ts';
import type { ApiMetrics } from './metrics.ts';

export const PRODUCT_CACHE_TTL_SECONDS = 60;
export const productCacheKey = (id: string) => `product:${id}`;

export interface FlashSaleView {
  id: string;
  sale_price_vnd: number;
  starts_at: string;
  ends_at: string;
  per_order_limit: number;
}

export interface ProductView {
  id: string;
  sku: string;
  name: string;
  price_vnd: number;
  image_path: string;
  available: number;
  /** The running or next flash sale. Clients compare starts_at and ends_at with the current time. */
  flash_sale: FlashSaleView | null;
  updated_at: string;
}

export interface CatalogDeps {
  db: Database;
  redis: Redis;
  metrics: ApiMetrics;
  logger: Logger;
}

const productColumns = {
  id: products.id,
  sku: products.sku,
  name: products.name,
  priceVnd: products.priceVnd,
  imagePath: products.imagePath,
  updatedAt: products.updatedAt,
  available: inventory.available,
};

type ProductRow = {
  id: string;
  sku: string;
  name: string;
  priceVnd: number;
  imagePath: string;
  updatedAt: Date;
  available: number;
};
type FlashSaleRow = typeof flashSales.$inferSelect;

export class Catalog {
  readonly #deps: CatalogDeps;

  constructor(deps: CatalogDeps) {
    this.#deps = deps;
  }

  async listProducts(): Promise<ProductView[]> {
    const { db, metrics } = this.#deps;
    const rows = await metrics.timeQuery('list_products', () =>
      db
        .select(productColumns)
        .from(products)
        .innerJoin(inventory, eq(inventory.productId, products.id))
        .orderBy(asc(products.sku)),
    );
    const sales = await metrics.timeQuery('list_flash_sales', () =>
      db
        .select()
        .from(flashSales)
        .where(gt(flashSales.endsAt, sql`now()`))
        .orderBy(asc(flashSales.startsAt)),
    );
    return rows.map((row) => toView(row, sales));
  }

  /** The product, from Redis when cached, or undefined when it does not exist. */
  async getProduct(id: string): Promise<ProductView | undefined> {
    const { redis, metrics, logger } = this.#deps;
    const key = productCacheKey(id);

    let cached: string | null = null;
    let cacheFailed = false;
    try {
      cached = await metrics.timeRedis('get', () => redis.get(key));
    } catch (err) {
      cacheFailed = true;
      logger.warn(
        { event: 'cache.read_failed', cache: 'product', err },
        'product cache read failed',
      );
    }
    if (cached !== null) {
      metrics.cacheRequests.inc({ cache: 'product', result: 'hit' });
      return JSON.parse(cached) as ProductView;
    }
    metrics.cacheRequests.inc({ cache: 'product', result: cacheFailed ? 'error' : 'miss' });

    const product = await this.#loadProduct(id);
    if (product !== undefined && !cacheFailed) {
      try {
        await metrics.timeRedis('set', () =>
          redis.set(key, JSON.stringify(product), 'EX', PRODUCT_CACHE_TTL_SECONDS),
        );
      } catch (err) {
        logger.warn(
          { event: 'cache.write_failed', cache: 'product', err },
          'product cache write failed',
        );
      }
    }
    return product;
  }

  async #loadProduct(id: string): Promise<ProductView | undefined> {
    const { db, metrics } = this.#deps;
    const [row] = await metrics.timeQuery('get_product', () =>
      db
        .select(productColumns)
        .from(products)
        .innerJoin(inventory, eq(inventory.productId, products.id))
        .where(eq(products.id, id)),
    );
    if (row === undefined) return undefined;
    const sales = await metrics.timeQuery('get_flash_sales', () =>
      db
        .select()
        .from(flashSales)
        .where(and(eq(flashSales.productId, id), gt(flashSales.endsAt, sql`now()`)))
        .orderBy(asc(flashSales.startsAt)),
    );
    return toView(row, sales);
  }
}

function toView(row: ProductRow, sales: FlashSaleRow[]): ProductView {
  const sale = sales.find((candidate) => candidate.productId === row.id);
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    price_vnd: row.priceVnd,
    image_path: row.imagePath,
    available: row.available,
    flash_sale:
      sale === undefined
        ? null
        : {
            id: sale.id,
            sale_price_vnd: sale.salePriceVnd,
            starts_at: sale.startsAt.toISOString(),
            ends_at: sale.endsAt.toISOString(),
            per_order_limit: sale.perOrderLimit,
          },
    updated_at: row.updatedAt.toISOString(),
  };
}
