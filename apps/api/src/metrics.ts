// api metrics on top of the shared HTTP and build metrics (architecture.md section 7.2).
// Label values are fixed names: a query or command name, never SQL text, a key or an id.
import { Counter, Gauge, Histogram, type Registry } from '@flashmart/telemetry';
import type { Pool } from 'pg';

const DB_BUCKETS = [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];
const REDIS_BUCKETS = [0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5];

export type CacheResult = 'hit' | 'miss' | 'error';

export function createApiMetrics(registry: Registry, pool: Pool) {
  const registers = [registry];

  const dbQueryDuration = new Histogram({
    name: 'flashmart_db_query_duration_seconds',
    help: 'Duration of database queries by fixed query name, including failed ones.',
    labelNames: ['query'],
    buckets: DB_BUCKETS,
    registers,
  });
  const redisCommandDuration = new Histogram({
    name: 'flashmart_redis_command_duration_seconds',
    help: 'Duration of Redis commands, including failed ones.',
    labelNames: ['command'],
    buckets: REDIS_BUCKETS,
    registers,
  });
  const cacheRequests = new Counter({
    name: 'flashmart_cache_requests_total',
    help: 'Cache lookups by result: hit, miss, or error (Redis failed and the database answered).',
    labelNames: ['cache', 'result'],
    registers,
  });
  const ordersCreated = new Counter({
    name: 'flashmart_orders_created_total',
    help: 'Orders created (stock reserved, status pending_payment).',
    registers,
  });
  const checkoutRejected = new Counter({
    name: 'flashmart_checkout_rejected_total',
    help: 'Checkouts refused with a 4xx, by reason: out_of_stock, rate_limited, invalid.',
    labelNames: ['reason'],
    registers,
  });
  const paymentCallbacks = new Counter({
    name: 'flashmart_payment_callbacks_total',
    help: 'Payment callbacks by result: processed, duplicate, invalid_signature.',
    labelNames: ['result'],
    registers,
  });
  const ordersPaid = new Counter({
    name: 'flashmart_orders_paid_total',
    help: 'Orders moved from pending_payment to paid.',
    registers,
  });
  const ordersClosed = new Counter({
    name: 'flashmart_orders_closed_total',
    help: 'Orders closed without payment, by reason: expired, payment_failed.',
    labelNames: ['reason'],
    registers,
  });
  const revenueVnd = new Counter({
    name: 'flashmart_revenue_vnd_total',
    help: 'Total of paid orders in VND.',
    registers,
  });
  const paymentConfirmation = new Histogram({
    name: 'flashmart_payment_confirmation_seconds',
    help: 'Time from the gateway recording a successful payment to the order becoming paid (SLO: 2 minutes).',
    // BR-P43: the SLO threshold of 120 s is a bucket boundary; 900 s is the longest an order lives.
    buckets: [1, 2, 5, 10, 30, 60, 120, 300, 600, 900],
    registers,
  });
  new Gauge({
    name: 'flashmart_db_pool_connections',
    help: 'PostgreSQL pool: total and idle connections, and queries waiting for a free connection.',
    labelNames: ['state'],
    registers,
    collect() {
      this.set({ state: 'total' }, pool.totalCount);
      this.set({ state: 'idle' }, pool.idleCount);
      this.set({ state: 'waiting' }, pool.waitingCount);
    },
  });

  return {
    cacheRequests,
    ordersCreated,
    checkoutRejected,
    paymentCallbacks,
    ordersPaid,
    ordersClosed,
    revenueVnd,
    paymentConfirmation,
    /** Runs `fn` and records its duration as `query`. */
    timeQuery<T>(query: string, fn: () => PromiseLike<T>): Promise<T> {
      return timed(dbQueryDuration.startTimer({ query }), fn);
    },
    /** Runs `fn` and records its duration as `command`. */
    timeRedis<T>(command: string, fn: () => PromiseLike<T>): Promise<T> {
      return timed(redisCommandDuration.startTimer({ command }), fn);
    },
  };
}

export type ApiMetrics = ReturnType<typeof createApiMetrics>;

async function timed<T>(end: () => unknown, fn: () => PromiseLike<T>): Promise<T> {
  try {
    return await fn();
  } finally {
    end();
  }
}
