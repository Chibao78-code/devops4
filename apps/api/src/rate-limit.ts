// Fixed window rate limits in Redis (docs/specs/S1-08-admin-rate-limit-audit.md BR-A22 to BR-A27;
// TL decision D17). One MULTI per request counts it in each of its windows:
//   INCR <key>; EXPIRE <key> <RATE_LIMIT_WINDOW_SECONDS> NX; PTTL <key>
// The first request of a window creates the key and starts its TTL. EXPIRE ... NX never moves the
// end of a running window, and refused requests are counted too, so a client that keeps retrying
// stays refused until the window ends, then gets a fresh window.
// A Redis error or a reply slower than the client's 500 ms commandTimeout lets the request through
// (fail open, BR-A26): checkout still checks stock in PostgreSQL, so the worst case is a burst the
// limit would have refused. The failure is logged (ratelimit.error) and counted.
import type { Logger } from '@flashmart/telemetry';
import type { Redis } from 'ioredis';
import { HttpError } from './http.ts';
import type { ApiMetrics, Limiter } from './metrics.ts';

export interface RateLimitConfig {
  windowSeconds: number;
  ordersPerCustomer: number;
  ordersPerIp: number;
  loginPerIp: number;
}

/** Which limit refused a request (the `limit` of a 429 body), and when to retry. */
export interface RateLimited {
  limit: 'customer' | 'ip';
  retryAfterSeconds: number;
}

/** Redis keys (architecture.md section 6). The customer_ref and the IP are values, never labels. */
export const rateLimitKey = {
  orders: (customerRef: string): string => `ratelimit:orders:${customerRef}`,
  ordersIp: (clientIp: string): string => `ratelimit:orders-ip:${clientIp}`,
  adminLoginIp: (clientIp: string): string => `ratelimit:admin-login-ip:${clientIp}`,
};

/** BR-A25: whole seconds until the window ends, at least 1. */
export function retryAfterSeconds(pttlMs: number, windowSeconds: number): number {
  // PTTL is -1 or -2 only if the key lost its TTL meanwhile: the window then lasts at most this long.
  const remainingMs = pttlMs > 0 ? pttlMs : windowSeconds * 1_000;
  return Math.max(1, Math.ceil(remainingMs / 1_000));
}

/** The 429 of BR-A25, with Retry-After. The route already set Cache-Control: private, no-store. */
export function rateLimitedError(limited: RateLimited): HttpError {
  return new HttpError(
    429,
    'rate_limited',
    { limit: limited.limit, retry_after_seconds: limited.retryAfterSeconds },
    { 'retry-after': String(limited.retryAfterSeconds) },
  );
}

export interface WindowCount {
  /** Requests counted in the window so far, this one included. */
  count: number;
  /** PTTL of the key: milliseconds until the window ends. */
  pttlMs: number;
}

export interface RateLimitsDeps {
  redis: Pick<Redis, 'multi'>;
  metrics: ApiMetrics;
  logger: Logger;
  config: RateLimitConfig;
}

export class RateLimits {
  readonly #deps: RateLimitsDeps;

  constructor(deps: RateLimitsDeps) {
    this.#deps = deps;
  }

  /**
   * BR-A23: one more order of `customerRef` from `clientIp`. Undefined while both counters are within
   * their limits, and when Redis failed. Over both limits, `customer` wins and the later end applies.
   */
  async checkOrder(customerRef: string, clientIp: string): Promise<RateLimited | undefined> {
    const { config } = this.#deps;
    const counts = await this.count('orders', [
      rateLimitKey.orders(customerRef),
      rateLimitKey.ordersIp(clientIp),
    ]);
    const [customer, ip] = counts ?? [];
    if (customer === undefined || ip === undefined) return undefined;
    const overCustomer = customer.count > config.ordersPerCustomer;
    const overIp = ip.count > config.ordersPerIp;
    if (!overCustomer && !overIp) return undefined;
    const pttlMs =
      overCustomer && overIp
        ? Math.max(customer.pttlMs, ip.pttlMs)
        : overCustomer
          ? customer.pttlMs
          : ip.pttlMs;
    return {
      limit: overCustomer ? 'customer' : 'ip',
      retryAfterSeconds: retryAfterSeconds(pttlMs, config.windowSeconds),
    };
  }

  /** BR-A24: one more login attempt from `clientIp`, counted before the body is read. */
  async checkLogin(clientIp: string): Promise<RateLimited | undefined> {
    const { config } = this.#deps;
    const [window] = (await this.count('admin_login', [rateLimitKey.adminLoginIp(clientIp)])) ?? [];
    if (window === undefined || window.count <= config.loginPerIp) return undefined;
    return {
      limit: 'ip',
      retryAfterSeconds: retryAfterSeconds(window.pttlMs, config.windowSeconds),
    };
  }

  /** BR-A22 for every key in one MULTI. Undefined when Redis failed: the caller lets it through. */
  async count(limiter: Limiter, keys: readonly string[]): Promise<WindowCount[] | undefined> {
    const { redis, metrics, logger, config } = this.#deps;
    try {
      const multi = redis.multi();
      for (const key of keys) {
        multi.incr(key).expire(key, config.windowSeconds, 'NX').pttl(key);
      }
      const replies = await metrics.timeRedis('ratelimit', () => multi.exec());
      if (replies === null) throw new Error('the MULTI block was discarded');
      return keys.map((_key, index) => {
        const block = replies.slice(index * 3, index * 3 + 3);
        const failed = block.find(([err]) => err !== null)?.[0];
        if (failed) throw failed;
        const [[, count], , [, pttl]] = block as [[null, unknown], unknown, [null, unknown]];
        return { count: Number(count), pttlMs: Number(pttl) };
      });
    } catch (err) {
      metrics.rateLimitErrors.inc({ limiter });
      logger.warn({ event: 'ratelimit.error', limiter, err }, 'ratelimit.error');
      return undefined;
    }
  }
}
