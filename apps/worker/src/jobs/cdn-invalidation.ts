// cdn-invalidation (spec section 6.5, architecture.md section 5.5): clear the caches of a product
// from the inside out.
//   1. Next.js: POST WEB_REVALIDATE_URL with the tag product:{id} (TL decision D15). Only HTTP 200 is
//      success. This step must not serve stale content, otherwise CloudFront would fetch the old page
//      again right after step 2.
//   2. Only after step 1 succeeded: CloudFront CreateInvalidation of the product's four paths
//      (CDN_INVALIDATION_MODE=cloudfront, staging), or one log line with the paths (log, local) (D14).
// A failure in either step fails the attempt and BullMQ retries both steps (BR-P86). Step 1 is
// harmless to repeat; step 2 sends the same CallerReference on every attempt of a job, so CloudFront
// returns the invalidation it already has instead of creating another.
import type { CdnInvalidationJob } from '@flashmart/jobs';
import { instrumentedFetch, type Logger, type Metrics } from '@flashmart/telemetry';
import {
  CreateInvalidationCommand,
  type CreateInvalidationCommandOutput,
} from '@aws-sdk/client-cloudfront';
import type { Job } from 'bullmq';
import type { CdnInvalidationMode } from '../config.ts';
import { errorCode, HttpStatusError } from '../errors.ts';
import type { Attempt, JobResult } from '../runner.ts';

/** Milliseconds (BR-P66). */
export const REVALIDATE_TIMEOUT_MS = 5_000;
export const CLOUDFRONT_TIMEOUT_MS = 10_000;

export type InvalidationStep = 'nextjs_revalidate' | 'cloudfront';

/** The product page, its API answer, and the two lists that show the product (BR-P85). */
export function cdnPaths(productId: string): string[] {
  return [
    `/products/${productId}`,
    `/api/public/products/${productId}`,
    '/',
    '/api/public/products',
  ];
}

/** Same value on every attempt of a job, so a retry never creates a second invalidation. */
export const callerReference = (jobId: string): string => `flashmart-cdn-${jobId}`;

/** The part of the CloudFront client the job uses; tests pass a fake, never AWS. */
export interface CloudFrontPort {
  send(
    command: CreateInvalidationCommand,
    options?: { abortSignal?: AbortSignal },
  ): Promise<CreateInvalidationCommandOutput>;
}

export interface CdnInvalidationDeps {
  /** Telemetry metrics: the revalidate call is timed as target="web", operation="revalidate". */
  metrics: Metrics;
  logger: Logger;
  revalidateUrl: string;
  revalidateToken: string;
  mode: CdnInvalidationMode;
  distributionId?: string;
  cloudfront?: CloudFrontPort;
}

export async function invalidateProduct(
  deps: CdnInvalidationDeps,
  change: CdnInvalidationJob,
  job: Job,
  attempt: Attempt,
): Promise<JobResult> {
  const { metrics, logger, mode } = deps;
  const fields = { product_id: change.product_id, reason: change.reason };
  const paths = cdnPaths(change.product_id);
  let step: InvalidationStep = 'nextjs_revalidate';
  let invalidationId: string | undefined;
  try {
    const response = await instrumentedFetch(
      metrics,
      { target: 'web', operation: 'revalidate', timeoutMs: REVALIDATE_TIMEOUT_MS },
      deps.revalidateUrl,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${deps.revalidateToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ tags: [`product:${change.product_id}`] }),
      },
    );
    if (response.status !== 200) throw new HttpStatusError('web revalidate', response.status);

    step = 'cloudfront';
    if (mode === 'cloudfront') {
      if (deps.cloudfront === undefined || deps.distributionId === undefined) {
        throw new Error(
          'CDN_INVALIDATION_MODE=cloudfront needs a CloudFront client and distribution',
        );
      }
      const output = await deps.cloudfront.send(
        new CreateInvalidationCommand({
          DistributionId: deps.distributionId,
          InvalidationBatch: {
            CallerReference: callerReference(String(job.id)),
            Paths: { Quantity: paths.length, Items: paths },
          },
        }),
        { abortSignal: AbortSignal.timeout(CLOUDFRONT_TIMEOUT_MS) },
      );
      invalidationId = output.Invalidation?.Id;
    }
  } catch (err) {
    logger[attempt.willRetry ? 'warn' : 'error'](
      {
        event: 'cdn.invalidation.failed',
        ...fields,
        step,
        attempt: attempt.number,
        will_retry: attempt.willRetry,
        error_code: errorCode(err),
        err,
      },
      'cdn.invalidation.failed',
    );
    throw err;
  }

  // CloudFront accepted the request (InProgress); the freshness-exporter measures when the edge
  // really serves the new content (BR-P87, S5-11).
  logger.info(
    {
      event: 'cdn.invalidation.succeeded',
      ...fields,
      mode,
      paths_count: paths.length,
      ...(mode === 'log' ? { paths } : { invalidation_id: invalidationId }),
      lag_ms: Date.now() - Date.parse(change.requested_at),
    },
    'cdn.invalidation.succeeded',
  );
  return { result: 'invalidated' };
}
