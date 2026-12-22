// The producer the api uses (TL decision D12). The api adds jobs after its transaction has committed,
// so a failure to add one must never fail the HTTP request: it is logged as `job.enqueue_failed`,
// counted in flashmart_queue_enqueue_failures_total{queue}, and the call resolves to false.
// The worker's startup reconciliation recreates lost `order-expiry` jobs (D7); a lost `order-paid`
// job means a confirmation e-mail is missing (spec A-14: best effort, no outbox in version 1).
import {
  Counter,
  currentRequestId,
  withProducerSpan,
  type Logger,
  type Registry,
} from '@flashmart/telemetry';
import { Queue, type JobsOptions } from 'bullmq';
import type { Redis } from 'ioredis';
import { cdnInvalidationJob, orderExpiryJob, orderPaidJob, type JobSpec } from './jobs.ts';
import { QUEUE, type QueueName } from './queues.ts';
import type { CdnInvalidationReason } from './schemas.ts';
import { withTraceContext } from './trace.ts';

/**
 * Longest an enqueue may hold up a request. Adding a job is one Redis script, a few milliseconds; the
 * limit matters when Redis hangs or has not connected yet (BullMQ waits for the connection).
 */
export const ENQUEUE_TIMEOUT_MS = 1_000;

/** The part of a BullMQ Queue the producer uses. */
export interface QueueClient {
  add(name: string, data: unknown, opts?: JobsOptions): Promise<unknown>;
  close(): Promise<void>;
}

export interface JobProducerOptions {
  /** ioredis client shared with BullMQ. BullMQ never closes a shared client: its owner does. */
  connection: Redis;
  logger: Logger;
  registry: Registry;
  timeoutMs?: number;
  /** Replaces the BullMQ queues in unit tests. */
  createQueue?: (name: QueueName) => QueueClient;
}

/** Queues the api adds jobs to. */
const PRODUCED_QUEUES = [QUEUE.orderExpiry, QUEUE.orderPaid, QUEUE.cdnInvalidation] as const;
type ProducedQueue = (typeof PRODUCED_QUEUES)[number];

export class EnqueueTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`enqueue took longer than ${timeoutMs} ms`);
    this.name = 'EnqueueTimeoutError';
  }
}

export class JobProducer {
  readonly #queues: Map<ProducedQueue, QueueClient>;
  readonly #logger: Logger;
  readonly #timeoutMs: number;
  readonly #failures: Counter<'queue'>;

  constructor(options: JobProducerOptions) {
    this.#logger = options.logger;
    this.#timeoutMs = options.timeoutMs ?? ENQUEUE_TIMEOUT_MS;
    const createQueue =
      options.createQueue ??
      ((name: QueueName) => bullQueue(name, options.connection, options.logger));
    this.#queues = new Map(PRODUCED_QUEUES.map((name) => [name, createQueue(name)]));
    this.#failures = new Counter({
      name: 'flashmart_queue_enqueue_failures_total',
      help: 'Jobs the api failed to add after its transaction committed, by queue.',
      labelNames: ['queue'],
      registers: [options.registry],
    });
    // Every series exists from the start, so increase() sees the first failure.
    for (const queue of PRODUCED_QUEUES) this.#failures.inc({ queue }, 0);
  }

  /** `order-expiry` for a new order, delayed until `expires_at` (BR-P70). */
  enqueueOrderExpiry(order: { id: string; expiresAt: Date }): Promise<boolean> {
    return this.#enqueue(
      QUEUE.orderExpiry,
      () => orderExpiryJob({ ...order, requestId: currentRequestId() }),
      { order_id: order.id },
    );
  }

  /** `order-paid` once an order became paid (BR-P38). */
  enqueueOrderPaid(orderId: string): Promise<boolean> {
    return this.#enqueue(
      QUEUE.orderPaid,
      () => orderPaidJob({ id: orderId, requestId: currentRequestId() }),
      { order_id: orderId },
    );
  }

  /**
   * `cdn-invalidation` after an admin change or a new flash sale (BR-P83, D35), or at a flash sale
   * boundary (`runAt`, D5).
   */
  enqueueCdnInvalidation(change: {
    productId: string;
    reason: CdnInvalidationReason;
    requestedAt: Date;
    runAt?: Date;
  }): Promise<boolean> {
    return this.#enqueue(
      QUEUE.cdnInvalidation,
      () => cdnInvalidationJob({ ...change, requestId: currentRequestId() }),
      { product_id: change.productId },
    );
  }

  async close(): Promise<void> {
    await Promise.all([...this.#queues.values()].map((queue) => queue.close()));
  }

  async #enqueue<Q extends ProducedQueue>(
    queue: Q,
    build: () => JobSpec<Q>,
    fields: Record<string, string>,
  ): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const job = build();
      const client = this.#queues.get(queue);
      if (client === undefined) throw new Error(`no queue ${queue}`);
      // A PRODUCER span; its context goes into the job data (tracing on only, plan 13.1).
      const adding = withProducerSpan(queue, {}, (carrier) =>
        client.add(job.name, withTraceContext(job.data, carrier), job.opts),
      );
      // When the timeout wins, a late rejection must not become an unhandled rejection.
      adding.catch(() => undefined);
      await Promise.race([
        adding,
        new Promise((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new EnqueueTimeoutError(this.#timeoutMs)),
            this.#timeoutMs,
          );
        }),
      ]);
      return true;
    } catch (err) {
      this.#failures.inc({ queue });
      this.#logger.error(
        { event: 'job.enqueue_failed', queue, ...fields, err },
        'job.enqueue_failed',
      );
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}

function bullQueue(name: QueueName, connection: Redis, logger: Logger): Queue {
  const queue = new Queue(name, { connection });
  // Connection errors also reach the owner's ioredis 'error' listener, and a failed add is logged as
  // job.enqueue_failed. Without a listener BullMQ would print them to stderr as plain text.
  queue.on('error', (err) =>
    logger.debug({ event: 'queue.error', queue: name, err }, 'queue.error'),
  );
  return queue;
}
