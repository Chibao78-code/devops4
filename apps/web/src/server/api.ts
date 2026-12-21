// Server-side api calls while rendering (docs/specs/S1-09-web.md BR-W01, BR-W02, BR-W51, BR-W53).
// The call goes straight to the api app port (API_INTERNAL_URL), not through Caddy, and is tagged
// product:{id}: one revalidateTag of that tag drops both the cached data and the cached page.
import { instrumentedFetch, isTimeout, type ClientResponse } from '@flashmart/telemetry';
import { parseProduct, type Product } from '../lib/api-types.ts';
import { productTag } from '../lib/revalidate.ts';
import { webRuntime } from './runtime.ts';

/** Seconds the product page and its data stay in the Next.js cache (architecture.md section 6). */
export const PRODUCT_REVALIDATE_SECONDS = 600;

/**
 * A failed api call during a render. `digest` is the request id, which Next.js keeps and hands to
 * the error page, so the page shows the same id as the logs of web and api (A-09).
 */
export class ApiError extends Error {
  readonly digest: string;

  constructor(message: string, requestId: string) {
    super(message);
    this.name = 'ApiError';
    this.digest = requestId;
  }
}

/** The product, or undefined when the api answers 404. Any other failure throws an ApiError. */
export async function fetchProduct(id: string): Promise<Product | undefined> {
  const { config, logger, metrics, currentRequestId } = webRuntime();
  const requestId = currentRequestId() ?? 'unknown';
  const started = performance.now();
  const fail = (message: string, fields: Record<string, unknown>): ApiError => {
    logger.warn(
      {
        event: 'api.request_failed',
        operation: 'get_product',
        duration_ms: Math.round(performance.now() - started),
        ...fields,
      },
      'api request failed',
    );
    return new ApiError(message, requestId);
  };

  let response: ClientResponse;
  try {
    response = await instrumentedFetch(
      metrics,
      { target: 'api', operation: 'get_product', timeoutMs: config.API_TIMEOUT_MS },
      new URL(`/api/public/products/${encodeURIComponent(id)}`, config.API_INTERNAL_URL),
      {
        // Explicit, because this bundle's copy of telemetry has no request context (runtime.ts).
        headers: { accept: 'application/json', 'x-request-id': requestId },
        next: { revalidate: PRODUCT_REVALIDATE_SECONDS, tags: [productTag(id)] },
      },
    );
  } catch (err) {
    throw fail('api get_product failed', { error_code: errorCode(err), err });
  }
  if (response.status === 404) return undefined;
  if (!response.ok) {
    throw fail(`api get_product answered ${response.status}`, { status_code: response.status });
  }
  let product: Product | undefined;
  try {
    product = parseProduct(JSON.parse(response.body));
  } catch {
    product = undefined;
  }
  if (product === undefined) {
    throw fail('api get_product answered an unexpected body', { error_code: 'invalid_body' });
  }
  return product;
}

function errorCode(err: unknown): string {
  if (isTimeout(err)) return 'timeout';
  const cause = err instanceof Error ? (err.cause as { code?: unknown } | undefined) : undefined;
  return typeof cause?.code === 'string' ? cause.code : 'network_error';
}
