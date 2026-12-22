// Chaos switches of the api (architecture.md section 8), on the shared Chaos class of telemetry.
// They act only when CHAOS_ENABLED=true and APP_ENV is not production: Chaos.value() returns the
// off value otherwise, and every switch below checks Chaos.value() each time it could act. Change them
// with the token on the internal port (deploy/scripts/chaos.ps1 or chaos.sh), for example
//   PUT http://127.0.0.1:9402/internal/chaos   (Authorization: Bearer $CHAOS_TOKEN)
//   body {"oversell": 1}                        (local stand-in of the GD-3 image)
// Every change logs `chaos.toggled` and sets flashmart_chaos_fault_enabled{fault}.
import {
  makeErrorsCacheable,
  type Chaos,
  type FaultDefinition,
  type Logger,
} from '@flashmart/telemetry';
import type { RequestHandler } from 'express';
import type { Redis } from 'ioredis';
import type { Pool, PoolClient } from 'pg';

export const API_FAULTS = {
  cache_errors: {
    description: '1: 5xx answers get a cacheable Cache-Control (public, max-age=60, s-maxage=60)',
    off: 0,
    min: 0,
    max: 1,
  },
  db_conn_leak: {
    description:
      '1: every request takes a connection from the PostgreSQL pool and never returns it',
    off: 0,
    min: 0,
    max: 1,
  },
  memory_leak_mb_per_min: {
    description: 'Memory kept and never freed, in MB per minute, until the container is OOM-killed',
    off: 0,
    min: 0,
    max: 1_024,
  },
  redis_quota_after: {
    description: 'N > 0: after N more commands Redis answers like a provider over its quota',
    off: 0,
    min: 0,
    max: 10_000_000,
  },
  oversell: {
    description:
      '1: checkout reads the stock, checks it in code, then decrements without the condition (GD-3)',
    off: 0,
    min: 0,
    max: 1,
  },
} satisfies Record<string, FaultDefinition>;

export type ApiFault = keyof typeof API_FAULTS;

const MB = 1024 * 1024;

/** The reply of a hosted Redis over its request quota (Upstash wording), as ioredis reports it. */
function quotaExceeded(limit: number, usage: number): Error {
  const err = new Error(`ERR max requests limit exceeded. Limit: ${limit}, Usage: ${usage}`);
  err.name = 'ReplyError';
  return err;
}
export const MEMORY_LEAK_TICK_MS = 1_000;

export interface ApiChaosDeps {
  chaos: Chaos;
  pool: Pool;
  logger: Logger;
}

/** The effects of the api switches. Each method does nothing while its switch is off. */
export class ApiChaos {
  readonly #chaos: Chaos;
  readonly #pool: Pool;
  readonly #logger: Logger;
  readonly #leakedClients: PoolClient[] = [];
  readonly #leakedMemory: Buffer[] = [];
  #leakedBytes = 0;
  #timer: NodeJS.Timeout | undefined;
  #quotaLimit = 0;
  #quotaUsed = 0;

  constructor(deps: ApiChaosDeps) {
    this.#chaos = deps.chaos;
    this.#pool = deps.pool;
    this.#logger = deps.logger;
  }

  get enabled(): boolean {
    return this.#chaos.enabled;
  }

  /** `oversell`: read in Orders.place for each order. */
  oversell(): boolean {
    return this.#chaos.value('oversell') === 1;
  }

  /** `cache_errors` and `db_conn_leak`, applied to every request of the app port. */
  middleware(): RequestHandler {
    return (_req, res, next) => {
      if (this.#chaos.value('cache_errors') === 1) {
        makeErrorsCacheable(res);
      }
      if (this.#chaos.value('db_conn_leak') === 1) {
        // Not awaited: the request goes on and waits for a connection like the leaky code would.
        this.#pool.connect().then(
          (client) => this.#leakedClients.push(client),
          () => undefined,
        );
      } else if (this.#leakedClients.length > 0) {
        this.#releaseConnections();
      }
      next();
    };
  }

  /** Connections taken by `db_conn_leak` and not released yet. */
  get leakedConnections(): number {
    return this.#leakedClients.length;
  }

  /** `redis_quota_after`: wraps every command of `redis`, pipelines and BullMQ scripts included. */
  wrapRedis(redis: Redis): void {
    const send = redis.sendCommand.bind(redis);
    redis.sendCommand = (...args: Parameters<Redis['sendCommand']>) => {
      const limit = this.#chaos.value('redis_quota_after');
      if (limit !== this.#quotaLimit) {
        // A new value starts a new count.
        this.#quotaLimit = limit;
        this.#quotaUsed = 0;
      }
      if (limit > 0) {
        this.#quotaUsed += 1;
        if (this.#quotaUsed > limit) {
          const [command] = args;
          command.reject(quotaExceeded(limit, this.#quotaUsed));
          return command.promise;
        }
      }
      return send(...args);
    };
  }

  /** `memory_leak_mb_per_min`: one allocation per second while the switch is on (stop with close). */
  startMemoryLeak(tickMs = MEMORY_LEAK_TICK_MS): void {
    if (this.#timer !== undefined || !this.#chaos.enabled) return;
    this.#timer = setInterval(() => this.leakMemory(tickMs), tickMs);
    this.#timer.unref();
  }

  /** Keeps the memory of `elapsedMs` at the current rate; frees it all once the switch is off. */
  leakMemory(elapsedMs: number): number {
    const mbPerMin = this.#chaos.value('memory_leak_mb_per_min');
    if (mbPerMin > 0) {
      const bytes = Math.round((mbPerMin * MB * elapsedMs) / 60_000);
      // Buffer.alloc fills with zeros, so the pages are really resident (RSS grows).
      this.#leakedMemory.push(Buffer.alloc(bytes));
      this.#leakedBytes += bytes;
    } else if (this.#leakedBytes > 0) {
      this.#logger.info(
        { event: 'chaos.memory_released', bytes: this.#leakedBytes },
        'chaos.memory_released',
      );
      this.#leakedMemory.length = 0;
      this.#leakedBytes = 0;
    }
    return this.#leakedBytes;
  }

  get leakedBytes(): number {
    return this.#leakedBytes;
  }

  #releaseConnections(): void {
    const count = this.#leakedClients.length;
    for (const client of this.#leakedClients.splice(0)) client.release();
    this.#logger.info({ event: 'chaos.connections_released', count }, 'chaos.connections_released');
  }

  /** Stops the memory timer and gives back what the switches still hold (graceful shutdown). */
  close(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    if (this.#leakedClients.length > 0) this.#releaseConnections();
    this.#leakedMemory.length = 0;
    this.#leakedBytes = 0;
  }
}
