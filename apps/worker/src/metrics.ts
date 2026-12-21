// Worker metrics on top of the shared HTTP and build metrics (architecture.md section 7.2, spec
// sections 6.6 and 6.7). Label values are fixed names: a query, queue or status name, or a SKU from
// the bounded product list (50 seeded products, no way to create more in version 1).
import { QUEUE_NAMES } from '@flashmart/jobs';
import { Counter, Gauge, Histogram, type Registry } from '@flashmart/telemetry';
import type { Pool } from 'pg';

/** Same buckets as the api, so both services can be read on one panel. */
const DB_BUCKETS = [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];

/** Seconds (spec section 6.7). */
export const JOB_DURATION_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];

/**
 * `completed`, `retried` (failed, BullMQ tries again) or `failed` (failed for good: no attempt left or
 * an error that is never retried). Alert JobsFailing counts `failed` (BR-P65).
 */
export const JOB_STATUSES = ['completed', 'retried', 'failed'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export function createWorkerMetrics(registry: Registry, pool: Pool) {
  const registers = [registry];

  const dbQueryDuration = new Histogram({
    name: 'flashmart_db_query_duration_seconds',
    help: 'Duration of database queries by fixed query name, including failed ones.',
    labelNames: ['query'],
    buckets: DB_BUCKETS,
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
  const ordersClosed = new Counter({
    name: 'flashmart_orders_closed_total',
    help: 'Orders closed without payment, by reason. The worker closes the expired ones.',
    labelNames: ['reason'],
    registers,
  });
  const jobDuration = new Histogram({
    name: 'flashmart_queue_job_duration_seconds',
    help: 'Duration of one job attempt, without the time it waited. status: completed, retried, failed.',
    labelNames: ['queue', 'status'],
    buckets: JOB_DURATION_BUCKETS,
    registers,
  });
  const inventoryAvailable = new Gauge({
    name: 'flashmart_inventory_available_units',
    help: 'inventory.available per product, refreshed by the business-metrics job every 30 s.',
    labelNames: ['sku'],
    registers,
  });
  const inventoryOversold = new Gauge({
    name: 'flashmart_inventory_oversold_units',
    help: 'Units sold (pending and paid orders) above the initial stock, 0 when not oversold.',
    labelNames: ['sku'],
    registers,
  });
  const ordersPendingStuck = new Gauge({
    name: 'flashmart_orders_pending_stuck',
    help: 'Orders still pending_payment more than 20 minutes after they were created.',
    registers,
  });

  // Series exist from the start, so increase() also sees the first expiry or the first failure.
  ordersClosed.inc({ reason: 'expired' }, 0);
  for (const queue of QUEUE_NAMES) {
    for (const status of JOB_STATUSES) jobDuration.zero({ queue, status });
  }

  return {
    ordersClosed,
    jobDuration,
    inventoryAvailable,
    inventoryOversold,
    ordersPendingStuck,
    /** Runs `fn` and records its duration as `query`. */
    async timeQuery<T>(query: string, fn: () => PromiseLike<T>): Promise<T> {
      const end = dbQueryDuration.startTimer({ query });
      try {
        return await fn();
      } finally {
        end();
      }
    },
  };
}

export type WorkerMetrics = ReturnType<typeof createWorkerMetrics>;
