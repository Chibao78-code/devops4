// The `cache_errors` chaos switch (architecture.md section 8), shared by api and web: a 5xx answer
// gets a Cache-Control that lets Caddy, CloudFront and browsers keep it, the bug that turns a
// one-second outage into a minute of cached errors. The caller decides when the switch is on
// (Chaos.value, which is the off value while chaos is disabled).
import type { ServerResponse } from 'node:http';

export const CACHEABLE_ERROR_CACHE_CONTROL = 'public, max-age=60, s-maxage=60';

type WriteHead = (...args: unknown[]) => ServerResponse;

/**
 * Rewrites Cache-Control of `res` to CACHEABLE_ERROR_CACHE_CONTROL when its status turns out to be
 * 5xx. Call it before the response is written; 2xx, 3xx and 4xx answers keep their own policy.
 */
export function makeErrorsCacheable(res: ServerResponse): void {
  const writeHead = res.writeHead.bind(res) as WriteHead;
  (res as unknown as { writeHead: WriteHead }).writeHead = (...args: unknown[]) => {
    const status = typeof args[0] === 'number' ? args[0] : res.statusCode;
    if (status >= 500) {
      res.setHeader('cache-control', CACHEABLE_ERROR_CACHE_CONTROL);
      // A headers object passed to writeHead wins over setHeader: rewrite it there too.
      const headers = args.find(
        (arg, index) => index > 0 && typeof arg === 'object' && arg !== null && !Array.isArray(arg),
      ) as Record<string, unknown> | undefined;
      if (headers !== undefined) {
        for (const key of Object.keys(headers)) {
          if (key.toLowerCase() === 'cache-control') delete headers[key];
        }
      }
    }
    return writeHead(...args);
  };
}
