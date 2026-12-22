// Chaos switch of web (architecture.md section 8): `cache_errors`, the same effect as in the api.
// It acts only when CHAOS_ENABLED=true and APP_ENV is not production (Chaos.value returns the off
// value otherwise). Change it with the token on the internal port, for example
//   PUT http://127.0.0.1:9401/internal/chaos  (Authorization: Bearer $CHAOS_TOKEN)  {"cache_errors": 1}
import { makeErrorsCacheable, type Chaos, type FaultDefinition } from '@flashmart/telemetry';
import type { ServerResponse } from 'node:http';

export const WEB_FAULTS = {
  cache_errors: {
    description: '1: 5xx pages get a cacheable Cache-Control (public, max-age=60, s-maxage=60)',
    off: 0,
    min: 0,
    max: 1,
  },
} satisfies Record<string, FaultDefinition>;

/** Applies the switches to one response of the app port, before Next.js writes it. */
export function applyWebChaos(chaos: Chaos, res: ServerResponse): void {
  if (chaos.value('cache_errors') === 1) {
    makeErrorsCacheable(res);
  }
}
