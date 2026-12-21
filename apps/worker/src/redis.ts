// Redis clients of the worker, both on REDIS_URL:
//   worker client  BullMQ Workers block on Redis while they wait for jobs, so their commands must wait
//                  for a reconnect instead of failing: BullMQ requires maxRetriesPerRequest: null.
//   queue client   Queue calls (adding e-mail and reconciliation jobs, job counts for /metrics) and the
//                  readiness PING fail at once while Redis is down, so a scrape or a health check
//                  answers quickly instead of queueing commands until Redis is back.
import type { Logger } from '@flashmart/telemetry';
import { Redis } from 'ioredis';

function logErrors(redis: Redis, logger: Logger, client: string): Redis {
  // Without a listener ioredis prints every reconnect failure as an unhandled error event.
  redis.on('error', (err) =>
    logger.warn({ event: 'redis.error', client, err }, 'redis connection error'),
  );
  return redis;
}

export function createWorkerRedis(url: string, logger: Logger): Redis {
  return logErrors(new Redis(url, { maxRetriesPerRequest: null }), logger, 'worker');
}

export function createQueueRedis(url: string, logger: Logger): Redis {
  return logErrors(
    new Redis(url, { enableOfflineQueue: false, maxRetriesPerRequest: 1, connectTimeout: 2_000 }),
    logger,
    'queue',
  );
}

/** Resolves once the client is connected, or rejects after `timeoutMs`. */
export function redisReady(redis: Redis, timeoutMs = 10_000): Promise<void> {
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
