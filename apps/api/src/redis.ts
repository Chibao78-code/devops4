// Redis client for the product cache. Commands fail fast while Redis is unreachable, so a request
// falls back to PostgreSQL instead of waiting for a reconnect (the cache is an optimisation, the
// database is the source of truth).
import type { Logger } from '@flashmart/telemetry';
import { Redis } from 'ioredis';

export const REDIS_COMMAND_TIMEOUT_MS = 500;

export function createRedis(url: string, logger: Logger): Redis {
  const redis = new Redis(url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
    connectTimeout: 2_000,
  });
  // Without a listener ioredis prints every reconnect failure as an unhandled error event.
  redis.on('error', (err) => logger.warn({ event: 'redis.error', err }, 'redis connection error'));
  return redis;
}

/** Resolves once the client is connected, or rejects after `timeoutMs`. */
export function redisReady(redis: Redis, timeoutMs = 5_000): Promise<void> {
  if (redis.status === 'ready') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      redis.off('ready', onReady);
      reject(new Error(`redis not ready after ${timeoutMs} ms`));
    }, timeoutMs);
    const onReady = (): void => {
      clearTimeout(timer);
      resolve();
    };
    redis.once('ready', onReady);
  });
}

/** QUIT when connected (lets pending replies arrive), otherwise just stop reconnecting. */
export async function closeRedis(redis: Redis): Promise<void> {
  if (redis.status === 'ready') {
    await redis.quit();
  } else {
    redis.disconnect();
  }
}
