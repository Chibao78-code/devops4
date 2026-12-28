// Admin changes to products and flash sales (docs/specs/S1-08-admin-rate-limit-audit.md sections 2.5
// to 2.8; TL decisions D5, D12, D18) and their audit events (S1-14).
// Each change is one transaction that first locks the product (SELECT ... FOR NO KEY UPDATE): two
// admins changing the same product run one after the other, and the audit line of the second shows
// the first one's new values as its old values. NO KEY UPDATE lets the foreign key check of a
// checkout (FOR KEY SHARE) through (AUD-backend-01, REM-05).
// Stock moves by a delta on both initial and available (D18), so initial - available stays the
// number of units held by pending orders or sold, and the InventoryOversold formula (sold - initial)
// still means a real oversell. A delta that would take available below 0 is refused with 409.
// Only after the commit: DEL Redis product:{id}, then the cdn-invalidation jobs (one at once for a
// product change; for a flash sale one at once and two delayed ones at starts_at and ends_at), then
// one audit line.
// Neither the DEL nor the enqueue can fail the request, since the change is saved: the response says
// cdn_invalidation "enqueue_failed" so the admin page can warn (BR-A52, BR-A53).
import type { JobProducer } from '@flashmart/jobs';
import type { Logger } from '@flashmart/telemetry';
import { and, asc, eq, gt, lt, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { actorFields, type AdminActor } from './admin-auth.ts';
import { productCacheKey } from './catalog.ts';
import type { Database } from './db/client.ts';
import { flashSales, inventory, products } from './db/schema.ts';
import { HttpError } from './http.ts';
import type { ApiMetrics } from './metrics.ts';
import { MAX_QUANTITY } from './orders.ts';

/** Keeps the largest order (10 lines of 10 units) within orders.total_vnd, an integer (A-06). */
export const MAX_PRICE_VND = 20_000_000;
export const MAX_STOCK_DELTA = 1_000_000;
export const MAX_AVAILABLE = 10_000_000;
export const MAX_FLASH_SALE_DAYS = 31;
const DAY_MS = 86_400_000;

/** Body of PATCH /api/admin/products/:id (`AdminProductPatch`): at least one field, no other. */
export const productPatchSchema = z
  .strictObject({
    price_vnd: z.number().int().min(1).max(MAX_PRICE_VND).optional(),
    stock_delta: z
      .number()
      .int()
      .min(-MAX_STOCK_DELTA)
      .max(MAX_STOCK_DELTA)
      .refine((delta) => delta !== 0, 'must not be 0')
      .optional(),
  })
  .refine(
    (patch) => patch.price_vnd !== undefined || patch.stock_delta !== undefined,
    'expected price_vnd, stock_delta or both',
  );
export type ProductPatch = z.output<typeof productPatchSchema>;

/** Body of POST /api/admin/flash-sales (`FlashSaleCreateRequest`). Times need a zone offset. */
export const flashSaleRequestSchema = z.strictObject({
  product_id: z.guid().transform((id) => id.toLowerCase()),
  sale_price_vnd: z.number().int().min(1).max(MAX_PRICE_VND),
  starts_at: z.iso.datetime({ offset: true }),
  ends_at: z.iso.datetime({ offset: true }),
  per_order_limit: z.number().int().min(1).max(MAX_QUANTITY),
});
export type FlashSaleRequest = z.output<typeof flashSaleRequestSchema>;

/** BR-A40: the time rules of a new flash sale at `now`. A start in the past starts the sale at once. */
export function flashSaleTimeProblems(request: FlashSaleRequest, now: number): string[] {
  const startsAt = Date.parse(request.starts_at);
  const endsAt = Date.parse(request.ends_at);
  if (Number.isNaN(startsAt) || Number.isNaN(endsAt)) return ['(body): invalid date'];
  const problems: string[] = [];
  if (endsAt <= startsAt) problems.push('ends_at: must be after starts_at');
  if (endsAt <= now) problems.push('ends_at: must be in the future');
  if (endsAt - startsAt > MAX_FLASH_SALE_DAYS * DAY_MS) {
    problems.push(`ends_at: must be at most ${MAX_FLASH_SALE_DAYS} days after starts_at`);
  }
  return problems;
}

export interface AdminFlashSale {
  id: string;
  product_id: string;
  sale_price_vnd: number;
  starts_at: string;
  ends_at: string;
  per_order_limit: number;
}

export interface AdminProductView {
  id: string;
  sku: string;
  name: string;
  price_vnd: number;
  initial: number;
  available: number;
  /** The later of products.updated_at and inventory.updated_at. */
  updated_at: string;
  /** Sales that have not ended, by starts_at. */
  flash_sales: AdminFlashSale[];
}

export type ChangedField = 'price_vnd' | 'stock';

export interface AdminProductUpdate extends AdminProductView {
  changed: ChangedField[];
  cdn_invalidation: 'queued' | 'enqueue_failed' | 'not_needed';
}

export interface FlashSaleCreated extends AdminFlashSale {
  /** `scheduled` when all three cdn-invalidation jobs were added (D5, D35), else `enqueue_failed`. */
  cdn_invalidation: 'scheduled' | 'enqueue_failed';
}

export interface AdminProductsDeps {
  db: Database;
  redis: Pick<Redis, 'del'>;
  metrics: ApiMetrics;
  logger: Logger;
  jobs: Pick<JobProducer, 'enqueueCdnInvalidation'>;
}

const productColumns = {
  id: products.id,
  sku: products.sku,
  name: products.name,
  priceVnd: products.priceVnd,
  productUpdatedAt: products.updatedAt,
  initial: inventory.initial,
  available: inventory.available,
  inventoryUpdatedAt: inventory.updatedAt,
};

interface ProductRow {
  id: string;
  sku: string;
  name: string;
  priceVnd: number;
  productUpdatedAt: Date;
  initial: number;
  available: number;
  inventoryUpdatedAt: Date;
}
type FlashSaleRow = typeof flashSales.$inferSelect;

function toFlashSale(sale: FlashSaleRow): AdminFlashSale {
  return {
    id: sale.id,
    product_id: sale.productId,
    sale_price_vnd: sale.salePriceVnd,
    starts_at: sale.startsAt.toISOString(),
    ends_at: sale.endsAt.toISOString(),
    per_order_limit: sale.perOrderLimit,
  };
}

function toView(row: ProductRow, sales: FlashSaleRow[]): AdminProductView {
  const updatedAt = Math.max(row.productUpdatedAt.getTime(), row.inventoryUpdatedAt.getTime());
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    price_vnd: row.priceVnd,
    initial: row.initial,
    available: row.available,
    updated_at: new Date(updatedAt).toISOString(),
    flash_sales: sales.filter((sale) => sale.productId === row.id).map(toFlashSale),
  };
}

export class AdminProducts {
  readonly #deps: AdminProductsDeps;

  constructor(deps: AdminProductsDeps) {
    this.#deps = deps;
  }

  /** GET /api/admin/products: straight from PostgreSQL, so a change shows at once (section 3.1). */
  async list(): Promise<AdminProductView[]> {
    const { db, metrics } = this.#deps;
    const rows = await metrics.timeQuery('admin_list_products', () =>
      db
        .select(productColumns)
        .from(products)
        .innerJoin(inventory, eq(inventory.productId, products.id))
        .orderBy(asc(products.sku)),
    );
    const sales = await metrics.timeQuery('admin_list_flash_sales', () =>
      db
        .select()
        .from(flashSales)
        .where(gt(flashSales.endsAt, sql`now()`))
        .orderBy(asc(flashSales.startsAt)),
    );
    return rows.map((row) => toView(row, sales));
  }

  /** BR-A30 to BR-A36, then BR-A50 and the audit event of BR-A62. `id` is a valid UUID. */
  async update(id: string, patch: ProductPatch, actor: AdminActor): Promise<AdminProductUpdate> {
    const { db, metrics, logger, jobs } = this.#deps;
    const { before, after, changed, sales } = await db.transaction(async (tx) => {
      // Locks the product and its inventory row until the commit. NO KEY UPDATE, not UPDATE: a
      // checkout holds the inventory row and then inserts order_items, whose foreign key takes
      // FOR KEY SHARE on the product row. FOR UPDATE would block that and deadlock (AUD-backend-01).
      const [locked] = await metrics.timeQuery('admin_lock_product', () =>
        tx
          .select(productColumns)
          .from(products)
          .innerJoin(inventory, eq(inventory.productId, products.id))
          .where(eq(products.id, id))
          .for('no key update'),
      );
      if (locked === undefined) throw new HttpError(404, 'product_not_found');
      const newPrice =
        patch.price_vnd !== undefined && patch.price_vnd !== locked.priceVnd
          ? patch.price_vnd
          : undefined;
      const delta = patch.stock_delta;
      const fields: ChangedField[] = [];
      let row: ProductRow = locked;

      if (newPrice !== undefined) {
        fields.push('price_vnd');
      }
      if (delta !== undefined) {
        fields.push('stock');
        // D18: the same delta on initial and available. The condition stays even though the row is
        // locked: the statement alone guarantees available ends between 0 and MAX_AVAILABLE.
        const [stock] = await metrics.timeQuery('admin_update_stock', () =>
          tx
            .update(inventory)
            .set({
              initial: sql`${inventory.initial} + ${delta}`,
              available: sql`${inventory.available} + ${delta}`,
              updatedAt: sql`now()`,
            })
            .where(
              and(
                eq(inventory.productId, locked.id),
                sql`${inventory.available} + ${delta} BETWEEN 0 AND ${MAX_AVAILABLE}`,
              ),
            )
            .returning({
              initial: inventory.initial,
              available: inventory.available,
              updatedAt: inventory.updatedAt,
            }),
        );
        if (stock === undefined) {
          // BR-A33: throwing rolls back the whole change, the price included.
          throw new HttpError(409, 'stock_out_of_range', { available: locked.available });
        }
        row = {
          ...row,
          initial: stock.initial,
          available: stock.available,
          inventoryUpdatedAt: stock.updatedAt,
        };
      }
      if (newPrice !== undefined) {
        const [price] = await metrics.timeQuery('admin_update_price', () =>
          tx
            .update(products)
            .set({ priceVnd: newPrice, updatedAt: sql`now()` })
            .where(eq(products.id, locked.id))
            .returning({ priceVnd: products.priceVnd, updatedAt: products.updatedAt }),
        );
        if (price === undefined) throw new Error('UPDATE products returned no row');
        row = { ...row, priceVnd: price.priceVnd, productUpdatedAt: price.updatedAt };
      }
      const current = await metrics.timeQuery('admin_list_flash_sales', () =>
        tx
          .select()
          .from(flashSales)
          .where(and(eq(flashSales.productId, locked.id), gt(flashSales.endsAt, sql`now()`)))
          .orderBy(asc(flashSales.startsAt)),
      );
      return { before: locked, after: row, changed: fields, sales: current };
    });

    const view = toView(after, sales);
    if (changed.length === 0) {
      // BR-A35: nothing changed, so nothing to invalidate or to audit.
      return { ...view, changed, cdn_invalidation: 'not_needed' };
    }

    const committedAt = new Date();
    await this.#dropCachedProduct(after.id);
    const queued = await jobs.enqueueCdnInvalidation({
      productId: after.id,
      reason: 'product_updated',
      requestedAt: committedAt,
    });
    const cdnInvalidation = queued ? 'queued' : 'enqueue_failed';
    metrics.adminActions.inc({ action: 'product_update' });
    logger.info(
      {
        event: 'admin.product.updated',
        ...actorFields(actor),
        product_id: after.id,
        product_sku: after.sku,
        changed,
        old_price_vnd: before.priceVnd,
        new_price_vnd: after.priceVnd,
        stock_delta: patch.stock_delta ?? 0,
        old_initial: before.initial,
        new_initial: after.initial,
        old_available: before.available,
        new_available: after.available,
        cdn_invalidation: cdnInvalidation,
      },
      'admin.product.updated',
    );
    return { ...view, changed, cdn_invalidation: cdnInvalidation };
  }

  /** BR-A40 to BR-A44: `request` passed flashSaleRequestSchema and flashSaleTimeProblems. */
  async createFlashSale(request: FlashSaleRequest, actor: AdminActor): Promise<FlashSaleCreated> {
    const { db, metrics, logger, jobs } = this.#deps;
    const startsAt = new Date(request.starts_at);
    const endsAt = new Date(request.ends_at);
    const { product, sale } = await db.transaction(async (tx) => {
      // The lock makes two creations for the same product run one after the other, and a creation
      // and a product change too (BR-A41). NO KEY UPDATE, not UPDATE: the foreign key of
      // order_items takes FOR KEY SHARE on the product row, so FOR UPDATE would make every checkout
      // of the product wait for the sale creation (REM-05, same pattern as AUD-backend-01).
      const [locked] = await metrics.timeQuery('admin_lock_product_for_sale', () =>
        tx
          .select({ id: products.id, sku: products.sku, priceVnd: products.priceVnd })
          .from(products)
          .where(eq(products.id, request.product_id))
          .for('no key update'),
      );
      if (locked === undefined) throw new HttpError(404, 'product_not_found');
      if (request.sale_price_vnd >= locked.priceVnd) {
        throw new HttpError(409, 'sale_price_not_lower', { price_vnd: locked.priceVnd });
      }
      // BR-A42: checkout and the product page take one sale per product, so sales never overlap,
      // ended ones included.
      const [overlap] = await metrics.timeQuery('admin_find_overlapping_sale', () =>
        tx
          .select({ id: flashSales.id })
          .from(flashSales)
          .where(
            and(
              eq(flashSales.productId, locked.id),
              lt(flashSales.startsAt, endsAt),
              gt(flashSales.endsAt, startsAt),
            ),
          )
          .orderBy(asc(flashSales.startsAt))
          .limit(1),
      );
      if (overlap !== undefined) {
        throw new HttpError(409, 'flash_sale_overlap', { flash_sale_id: overlap.id });
      }
      const [created] = await metrics.timeQuery('admin_insert_flash_sale', () =>
        tx
          .insert(flashSales)
          .values({
            productId: locked.id,
            salePriceVnd: request.sale_price_vnd,
            startsAt,
            endsAt,
            perOrderLimit: request.per_order_limit,
          })
          .returning(),
      );
      if (created === undefined) throw new Error('INSERT INTO flash_sales returned no row');
      return { product: locked, sale: created };
    });

    const committedAt = new Date();
    // The cached product view shows the running or next sale, so it is stale from now on (BR-A43).
    await this.#dropCachedProduct(product.id);
    // D35: one job at once, so the product page shows the coming sale right away (AC-S1-09-05); its
    // requested_at is the commit, as for a product change (BR-A50).
    // D5: the shown price changes again at starts_at and at ends_at; each of those jobs runs then,
    // and its requested_at is that moment, so lag_ms counts from the price change (BR-A51).
    // The three requested_at differ, so do the CloudFront CallerReferences made from them (D33).
    const queued = await Promise.all([
      jobs.enqueueCdnInvalidation({
        productId: product.id,
        reason: 'flash_sale',
        requestedAt: committedAt,
      }),
      ...[sale.startsAt, sale.endsAt].map((at) =>
        jobs.enqueueCdnInvalidation({
          productId: product.id,
          reason: 'flash_sale',
          requestedAt: at,
          runAt: at,
        }),
      ),
    ]);
    const cdnInvalidation = queued.every(Boolean) ? 'scheduled' : 'enqueue_failed';
    metrics.adminActions.inc({ action: 'flash_sale_create' });
    const view = toFlashSale(sale);
    logger.info(
      {
        event: 'admin.flash_sale.created',
        ...actorFields(actor),
        flash_sale_id: view.id,
        product_id: product.id,
        product_sku: product.sku,
        price_vnd: product.priceVnd,
        sale_price_vnd: view.sale_price_vnd,
        starts_at: view.starts_at,
        ends_at: view.ends_at,
        per_order_limit: view.per_order_limit,
        cdn_invalidation: cdnInvalidation,
      },
      'admin.flash_sale.created',
    );
    return { ...view, cdn_invalidation: cdnInvalidation };
  }

  /** BR-A52: a failed DEL is logged; the cached copy expires within 60 seconds anyway. */
  async #dropCachedProduct(productId: string): Promise<void> {
    const { redis, metrics, logger } = this.#deps;
    try {
      await metrics.timeRedis('del', () => redis.del(productCacheKey(productId)));
    } catch (err) {
      logger.warn(
        { event: 'cache.invalidate_failed', cache: 'product', product_id: productId, err },
        'cache.invalidate_failed',
      );
    }
  }
}
