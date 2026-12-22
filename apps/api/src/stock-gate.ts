// GD-1 action item (plan 8.2): an atomic stock pre-check in Redis before the checkout transaction.
// During a flash sale most orders arrive after the stock is gone; without the gate each of them
// still takes a pool connection and waits on the row lock of the hot inventory row. The gate turns
// them away from Redis in a millisecond.
//
// PostgreSQL stays the source of truth: the conditional UPDATE of Orders still decides every order
// the gate lets through. The gate is only allowed to be too generous, never to sell:
//   - key stock-gate:<product_id> holds the units the gate still lets through; a missing key is
//     seeded from inventory.available (SET NX with a TTL), so restocks, expired orders and admin
//     changes reach the gate within STOCK_GATE_TTL_SECONDS;
//   - one Lua script checks every line of the order and decrements all of them, or none;
//   - when the transaction does not reserve (out of stock in the database, invalid order, error),
//     the units go back to the gate;
//   - when Redis fails, the order goes on to the database (fail open, like the cache and the rate
//     limiter).
// Off unless STOCK_GATE_ENABLED=true. Metric: flashmart_stock_gate_decisions_total{result}.
import type { Logger } from '@flashmart/telemetry';
import { inArray } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Database } from './db/client.ts';
import { inventory } from './db/schema.ts';
import type { ApiMetrics } from './metrics.ts';

export const STOCK_GATE_PREFIX = 'stock-gate:';
export const STOCK_GATE_RESULTS = ['pass', 'reject', 'bypass', 'error'] as const;
export type StockGateResult = (typeof STOCK_GATE_RESULTS)[number];

/** Returns 0 when every line fits (all decremented), i when line i does not fit, -1 when a key is missing. */
const RESERVE = `
for i, key in ipairs(KEYS) do
  local units = redis.call('GET', key)
  if not units then return -1 end
  if tonumber(units) < tonumber(ARGV[i]) then return i end
end
for i, key in ipairs(KEYS) do
  redis.call('DECRBY', key, ARGV[i])
end
return 0`;

/** Adds the units back, only to keys that still exist: an expired key is seeded again, never rebuilt. */
const RELEASE = `
for i, key in ipairs(KEYS) do
  if redis.call('EXISTS', key) == 1 then redis.call('INCRBY', key, ARGV[i]) end
end
return 0`;

export interface GateLine {
  product_id: string;
  quantity: number;
}

export type GateDecision =
  | { result: 'pass'; release: () => Promise<void> }
  | { result: 'reject'; productId: string }
  /** The gate cannot judge (unknown product) or Redis failed: the database decides alone. */
  | { result: 'bypass' | 'error' };

export interface StockGateDeps {
  redis: Redis;
  db: Database;
  metrics: ApiMetrics;
  logger: Logger;
  ttlSeconds: number;
}

export class StockGate {
  readonly #deps: StockGateDeps;

  constructor(deps: StockGateDeps) {
    this.#deps = deps;
  }

  /** Checks and takes the units of `lines` in Redis. Never throws: a Redis failure is `error`. */
  async reserve(lines: readonly GateLine[]): Promise<GateDecision> {
    const { metrics, logger } = this.#deps;
    const keys = lines.map((line) => STOCK_GATE_PREFIX + line.product_id);
    const quantities = lines.map((line) => line.quantity);
    try {
      let answer = await this.#run(keys, quantities);
      if (answer === -1) {
        if (!(await this.#seed(lines))) {
          // An unknown product: the transaction answers 400 unknown_product, not the gate.
          metrics.stockGateDecisions.inc({ result: 'bypass' });
          return { result: 'bypass' };
        }
        answer = await this.#run(keys, quantities);
      }
      if (answer === -1) throw new Error('stock gate keys missing after seeding');
      if (answer > 0) {
        metrics.stockGateDecisions.inc({ result: 'reject' });
        return { result: 'reject', productId: lines[answer - 1]?.product_id ?? '' };
      }
      metrics.stockGateDecisions.inc({ result: 'pass' });
      return { result: 'pass', release: () => this.#release(keys, quantities) };
    } catch (err) {
      metrics.stockGateDecisions.inc({ result: 'error' });
      logger.warn({ event: 'stock_gate.failed', err }, 'stock gate failed, the database decides');
      return { result: 'error' };
    }
  }

  async #run(keys: string[], quantities: number[]): Promise<number> {
    const answer = await this.#deps.metrics.timeRedis('stock_gate_reserve', () =>
      this.#deps.redis.eval(RESERVE, keys.length, ...keys, ...quantities),
    );
    return Number(answer);
  }

  /** Seeds the missing keys from the database, the source of truth; false when a product is unknown. */
  async #seed(lines: readonly GateLine[]): Promise<boolean> {
    const { db, redis, metrics, ttlSeconds } = this.#deps;
    const rows = await metrics.timeQuery('stock_gate_seed', () =>
      db
        .select({ productId: inventory.productId, available: inventory.available })
        .from(inventory)
        .where(
          inArray(
            inventory.productId,
            lines.map((line) => line.product_id),
          ),
        ),
    );
    const pipeline = redis.pipeline();
    for (const row of rows) {
      pipeline.set(
        STOCK_GATE_PREFIX + row.productId,
        Math.max(0, row.available),
        'EX',
        ttlSeconds,
        'NX',
      );
    }
    await metrics.timeRedis('stock_gate_seed', () => pipeline.exec());
    return rows.length === lines.length;
  }

  /** Gives the units back after the database did not reserve them. Never throws. */
  async #release(keys: string[], quantities: number[]): Promise<void> {
    const { redis, metrics, logger } = this.#deps;
    try {
      await metrics.timeRedis('stock_gate_release', () =>
        redis.eval(RELEASE, keys.length, ...keys, ...quantities),
      );
    } catch (err) {
      logger.warn({ event: 'stock_gate.release_failed', err }, 'stock gate release failed');
    }
  }
}
