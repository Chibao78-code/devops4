// Checkout (architecture.md section 5.2).
// Stock is reserved inside one transaction with a conditional UPDATE:
//   UPDATE inventory SET available = available - $qty WHERE product_id = $id AND available >= $qty
// PostgreSQL locks the row for the UPDATE and re-checks the condition after a concurrent transaction
// commits, so two buyers can never take the same unit and stock never goes below zero.
// (The chaos switch `oversell`, local stand-in of the GD-3 image, replaces it with the unsafe
// read-check-decrement of #reserveWithoutCondition; it is off unless chaos is enabled.)
// After the commit the order gets its order-expiry job, delayed until expires_at (S1-07, TL D12);
// a failure to add it is logged and counted, never returned to the buyer.
// Before any of this, the order counts against two fixed-window rate limits (S1-08 BR-A23): one per
// customer_ref and a wider one per client IP. Over either, the answer is 429 and nothing is reserved.
import type { JobProducer } from '@flashmart/jobs';
import { currentRequestId, type Logger } from '@flashmart/telemetry';
import { and, eq, gt, gte, inArray, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApiChaos } from './chaos.ts';
import type { Database } from './db/client.ts';
import {
  flashSales,
  INVENTORY_AVAILABLE_CHECK,
  inventory,
  orderItems,
  orders,
  products,
} from './db/schema.ts';
import { HttpError } from './http.ts';
import type { ApiMetrics } from './metrics.ts';
import { PaymentProviderError, type PaymentClient } from './payment-client.ts';
import { rateLimitedError, type RateLimits } from './rate-limit.ts';

export const ORDER_TTL_MINUTES = 15;
export const MAX_ITEMS = 10;
export const MAX_QUANTITY = 10;

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** PostgreSQL error 23514 on the stock CHECK constraint, raw or wrapped by Drizzle (err.cause). */
export function isStockCheckViolation(err: unknown): boolean {
  for (
    let current = err, depth = 0;
    depth < 3 && typeof current === 'object' && current !== null;
    depth += 1
  ) {
    const { code, constraint, cause } = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (code === '23514' && constraint === INVENTORY_AVAILABLE_CHECK) return true;
    current = cause;
  }
  return false;
}

const productId = z.guid().transform((id) => id.toLowerCase());

export const orderRequestSchema = z
  .object({
    /** Fake reference from k6 or the web app; never an e-mail or phone number. */
    customer_ref: z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/),
    items: z
      .array(
        z.object({
          product_id: productId,
          quantity: z.number().int().min(1).max(MAX_QUANTITY),
        }),
      )
      .min(1)
      .max(MAX_ITEMS),
  })
  .refine((order) => new Set(order.items.map((i) => i.product_id)).size === order.items.length, {
    message: 'each product may appear only once',
    path: ['items'],
  });

export type OrderRequest = z.output<typeof orderRequestSchema>;
export type RejectReason = 'out_of_stock' | 'rate_limited' | 'invalid';

export interface PlacedOrder {
  order_id: string;
  status: 'pending_payment';
  total_vnd: number;
  expires_at: string;
  pay_url: string;
}

export interface OrderView {
  order_id: string;
  status: string;
  total_vnd: number;
  created_at: string;
  expires_at: string;
  paid_at: string | null;
  closed_at: string | null;
  close_reason: string | null;
  items: {
    product_id: string;
    sku: string;
    name: string;
    quantity: number;
    unit_price_vnd: number;
  }[];
}

export interface OrdersDeps {
  db: Database;
  metrics: ApiMetrics;
  logger: Logger;
  payments: PaymentClient;
  jobs: Pick<JobProducer, 'enqueueOrderExpiry'>;
  limits: Pick<RateLimits, 'checkOrder'>;
  /** Chaos switch `oversell` (src/chaos.ts); absent or off: the conditional UPDATE above. */
  chaos?: Pick<ApiChaos, 'oversell'>;
}

export class Orders {
  readonly #deps: OrdersDeps;

  constructor(deps: OrdersDeps) {
    this.#deps = deps;
  }

  /** Counts and logs a rejected checkout, and returns the error to throw. */
  reject(
    reason: RejectReason,
    status: number,
    code: string,
    details: Record<string, unknown> = {},
  ): HttpError {
    this.#deps.metrics.checkoutRejected.inc({ reason });
    this.#deps.logger.info(
      { event: 'checkout.rejected', reason, code, ...details },
      'checkout rejected',
    );
    return new HttpError(status, code, details);
  }

  /**
   * BR-A23: counts the order against the rate limits of its customer_ref and of `clientIp`, and
   * throws the 429 when one is over (BR-A25). Redis failing lets the order through (BR-A26).
   */
  async admit(request: OrderRequest, clientIp: string): Promise<void> {
    const { limits, metrics, logger } = this.#deps;
    const limited = await limits.checkOrder(request.customer_ref, clientIp);
    if (limited === undefined) return;
    metrics.checkoutRejected.inc({ reason: 'rate_limited' });
    // Neither the customer_ref nor the IP is logged (BR-P92).
    logger.info(
      {
        event: 'checkout.rejected',
        reason: 'rate_limited',
        code: 'rate_limited',
        limit: limited.limit,
        retry_after_s: limited.retryAfterSeconds,
      },
      'checkout rejected',
    );
    throw rateLimitedError(limited);
  }

  async place(request: OrderRequest): Promise<PlacedOrder> {
    const { db, metrics, logger, payments, jobs } = this.#deps;
    // A fixed lock order: two multi-item orders cannot deadlock on each other's inventory rows.
    const items = [...request.items].sort((a, b) => a.product_id.localeCompare(b.product_id));
    const ids = items.map((item) => item.product_id);

    const order = await db.transaction(async (tx) => {
      const prices = await metrics.timeQuery('get_order_products', () =>
        tx
          .select({ id: products.id, priceVnd: products.priceVnd })
          .from(products)
          .where(inArray(products.id, ids)),
      );
      if (prices.length !== ids.length) {
        throw this.reject('invalid', 400, 'unknown_product');
      }
      const sales = await metrics.timeQuery('get_active_flash_sales', () =>
        tx
          .select()
          .from(flashSales)
          .where(
            and(
              inArray(flashSales.productId, ids),
              lte(flashSales.startsAt, sql`now()`),
              gt(flashSales.endsAt, sql`now()`),
            ),
          ),
      );

      const lines = items.map((item) => {
        const sale = sales.find((s) => s.productId === item.product_id);
        if (sale !== undefined && item.quantity > sale.perOrderLimit) {
          throw this.reject('invalid', 400, 'quantity_over_limit', {
            product_id: item.product_id,
            per_order_limit: sale.perOrderLimit,
          });
        }
        const price = prices.find((p) => p.id === item.product_id)?.priceVnd ?? 0;
        return { ...item, unitPriceVnd: sale?.salePriceVnd ?? price };
      });

      for (const line of lines) {
        const reserved =
          this.#deps.chaos?.oversell() === true
            ? await this.#reserveWithoutCondition(tx, line).catch((err: unknown) =>
                this.#stockCheckAsEmpty(err, line.product_id),
              )
            : await metrics
                .timeQuery('reserve_stock', () =>
                  tx
                    .update(inventory)
                    .set({
                      available: sql`${inventory.available} - ${line.quantity}`,
                      updatedAt: sql`now()`,
                    })
                    .where(
                      and(
                        eq(inventory.productId, line.product_id),
                        gte(inventory.available, line.quantity),
                      ),
                    )
                    .returning({ productId: inventory.productId }),
                )
                .catch((err: unknown) => this.#stockCheckAsEmpty(err, line.product_id));
        if (reserved.length === 0) {
          // Throwing rolls back the stock already reserved for earlier lines of this order.
          throw this.reject('out_of_stock', 409, 'out_of_stock', { product_id: line.product_id });
        }
      }

      const totalVnd = lines.reduce((sum, line) => sum + line.unitPriceVnd * line.quantity, 0);
      const [created] = await metrics.timeQuery('insert_order', () =>
        tx
          .insert(orders)
          .values({
            totalVnd,
            customerRef: request.customer_ref,
            requestId: currentRequestId() ?? null,
            expiresAt: sql`now() + make_interval(mins => ${ORDER_TTL_MINUTES})`,
          })
          .returning({ id: orders.id, totalVnd: orders.totalVnd, expiresAt: orders.expiresAt }),
      );
      if (created === undefined) throw new Error('INSERT INTO orders returned no row');
      await metrics.timeQuery('insert_order_items', () =>
        tx.insert(orderItems).values(
          lines.map((line) => ({
            orderId: created.id,
            productId: line.product_id,
            quantity: line.quantity,
            unitPriceVnd: line.unitPriceVnd,
          })),
        ),
      );
      return created;
    });

    metrics.ordersCreated.inc();
    logger.info(
      {
        event: 'order.created',
        order_id: order.id,
        total_vnd: order.totalVnd,
        items: items.length,
      },
      'order.created',
    );
    // After the commit (architecture.md section 5.2 step 4, BR-P70): never throws, see JobProducer.
    await jobs.enqueueOrderExpiry({ id: order.id, expiresAt: order.expiresAt });

    let payUrl: string;
    try {
      const session = await payments.createSession({
        orderId: order.id,
        amountVnd: order.totalVnd,
        returnUrl: `/orders/${order.id}`,
        expiresAt: order.expiresAt,
      });
      payUrl = session.pay_url;
    } catch (err) {
      if (!(err instanceof PaymentProviderError)) throw err;
      // Version 1 keeps the order pending: its stock stays reserved until the order expires (S1-07).
      logger.error(
        { event: 'payment.session_failed', order_id: order.id, timed_out: err.timedOut, err },
        'payment session failed',
      );
      throw err.timedOut
        ? new HttpError(504, 'payment_provider_timeout', { order_id: order.id })
        : new HttpError(502, 'payment_provider_error', { order_id: order.id });
    }

    return {
      order_id: order.id,
      status: 'pending_payment',
      total_vnd: order.totalVnd,
      expires_at: order.expiresAt.toISOString(),
      pay_url: payUrl,
    };
  }

  /**
   * GD-3 (chaos switch `oversell`, the code of the `...-oversell` image): the classic
   * check-then-act race. The SELECT takes no lock, so concurrent checkouts all see the same stock,
   * pass the check in code, and the UPDATE without `available >= quantity` takes the stock below
   * zero (version 1 has no CHECK constraint on purpose). InventoryOversold catches it.
   */
  async #reserveWithoutCondition(
    tx: Transaction,
    line: { product_id: string; quantity: number },
  ): Promise<{ productId: string }[]> {
    const { metrics } = this.#deps;
    const [stock] = await metrics.timeQuery('read_stock', () =>
      tx
        .select({ available: inventory.available })
        .from(inventory)
        .where(eq(inventory.productId, line.product_id)),
    );
    if (stock === undefined || stock.available < line.quantity) return [];
    return metrics.timeQuery('reserve_stock', () =>
      tx
        .update(inventory)
        .set({
          available: sql`${inventory.available} - ${line.quantity}`,
          updatedAt: sql`now()`,
        })
        .where(eq(inventory.productId, line.product_id))
        .returning({ productId: inventory.productId }),
    );
  }

  /**
   * GD-3 action item: a decrement that would take the stock below zero is refused by the database
   * (CHECK inventory_available_non_negative). That is the same answer as an empty conditional UPDATE:
   * nothing reserved, 409 out_of_stock; the throw that follows rolls the transaction back. The
   * conditional UPDATE never hits it, so the warning means a code path without the condition ran.
   */
  #stockCheckAsEmpty(err: unknown, productId: string): { productId: string }[] {
    if (!isStockCheckViolation(err)) throw err;
    this.#deps.logger.warn(
      {
        event: 'stock.check_violation',
        product_id: productId,
        constraint: INVENTORY_AVAILABLE_CHECK,
      },
      'stock check constraint refused a decrement',
    );
    return [];
  }

  async get(id: string): Promise<OrderView | undefined> {
    const { db, metrics } = this.#deps;
    const [order] = await metrics.timeQuery('get_order', () =>
      db.select().from(orders).where(eq(orders.id, id)),
    );
    if (order === undefined) return undefined;
    const items = await metrics.timeQuery('get_order_items', () =>
      db
        .select({
          product_id: orderItems.productId,
          sku: products.sku,
          name: products.name,
          quantity: orderItems.quantity,
          unit_price_vnd: orderItems.unitPriceVnd,
        })
        .from(orderItems)
        .innerJoin(products, eq(products.id, orderItems.productId))
        .where(eq(orderItems.orderId, id)),
    );
    return {
      order_id: order.id,
      status: order.status,
      total_vnd: order.totalVnd,
      created_at: order.createdAt.toISOString(),
      expires_at: order.expiresAt.toISOString(),
      paid_at: order.paidAt?.toISOString() ?? null,
      closed_at: order.closedAt?.toISOString() ?? null,
      close_reason: order.closeReason,
      items,
    };
  }
}
