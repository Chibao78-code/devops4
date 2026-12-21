// web metrics on top of the shared HTTP and build metrics (docs/specs/S1-09-web.md section 6.1).
// Label values are fixed names: never a tag, a product id or a URL.
import { Counter, type Registry } from '@flashmart/telemetry';

export type RevalidateResult = 'revalidated' | 'unauthorized' | 'invalid' | 'failed';
export type RenderType = 'request' | 'revalidate';

export const REVALIDATE_RESULTS: readonly RevalidateResult[] = [
  'revalidated',
  'unauthorized',
  'invalid',
  'failed',
];

export function createWebMetrics(registry: Registry) {
  const registers = [registry];
  const metrics = {
    revalidations: new Counter({
      name: 'flashmart_revalidations_total',
      help: 'POST /internal/revalidate calls on the internal port, by result: revalidated, unauthorized, invalid, failed.',
      labelNames: ['result'],
      registers,
    }),
    pageRenderErrors: new Counter({
      name: 'flashmart_page_render_errors_total',
      help: 'Server render errors by route template; render_type revalidate is a failed background re-render (the old page is still served).',
      labelNames: ['route', 'render_type'],
      registers,
    }),
  };
  // Series exist from the start, so rate() and alerts see 0 instead of no data.
  for (const result of REVALIDATE_RESULTS) metrics.revalidations.inc({ result }, 0);
  for (const renderType of ['request', 'revalidate'] satisfies RenderType[]) {
    metrics.pageRenderErrors.inc({ route: '/products/:id', render_type: renderType }, 0);
  }
  return metrics;
}

export type WebMetrics = ReturnType<typeof createWebMetrics>;
