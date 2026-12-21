// QA suite for the CloudFront step of cdn-invalidation (S1-07): docs/qa/test-cases-sprint-1.md
// TC-S1-07-07, spec BR-P85 and BR-P86, TL decision D33: "CloudFront CallerReference =
// flashmart-cdn-{product_id}-{requested_at as epoch ms}: unique per change and stable across retries of
// the same job, also after Redis loses its data". A Redis without its data numbers new jobs from 1
// again, so a reference built from the job id can name an older, different invalidation: BUG-003.
// No AWS call: the fake CloudFront client of ../fake-web.ts records the commands.
import { cdnInvalidationJob } from '@flashmart/jobs';
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { invalidateProduct } from '../../src/jobs/cdn-invalidation.ts';
import { fakeCloudFront, startFakeWeb, type FakeWeb } from '../fake-web.ts';
import { fakeJob, memoryLogger, testMetrics } from '../helpers.ts';

const productA = '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77';
const productB = 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c';
const lastAttempt = { number: 1, max: 5, willRetry: true };

const servers: FakeWeb[] = [];
after(() => Promise.all(servers.map((server) => server.close())));

/** CallerReference sent to CloudFront for one change, run as the BullMQ job `jobId`. */
async function callerReferenceOf(
  change: { productId: string; requestedAt: Date },
  jobId: string,
): Promise<string | undefined> {
  const web = await startFakeWeb([200]);
  servers.push(web);
  const cloudfront = fakeCloudFront('ok');
  const { data } = cdnInvalidationJob({ ...change, reason: 'product_updated' });
  await invalidateProduct(
    {
      metrics: testMetrics().metrics,
      logger: memoryLogger('silent').logger,
      revalidateUrl: web.url,
      revalidateToken: 'revalidate-token-0123456789',
      mode: 'cloudfront',
      distributionId: 'E1A2SI6ABUP8J5',
      cloudfront,
    },
    data,
    fakeJob(data, { attempts: 5, id: jobId }),
    lastAttempt,
  );
  return cloudfront.commands[0]?.input.InvalidationBatch?.CallerReference;
}

describe('CloudFront CallerReference (TC-S1-07-07, BR-P86, D33)', () => {
  const requestedAt = new Date('2027-01-05T09:30:12.345Z');

  it(
    'is flashmart-cdn-{product_id}-{requested_at in epoch ms}, whatever the job id',
    { todo: 'BUG-003: the reference is flashmart-cdn-{job id}' },
    async () => {
      const reference = await callerReferenceOf({ productId: productA, requestedAt }, '17');
      assert.equal(reference, `flashmart-cdn-${productA}-${requestedAt.getTime()}`);
    },
  );

  it(
    'stays the same for one change when Redis lost its data and the job got another id',
    { todo: 'BUG-003: the reference follows the BullMQ job id' },
    async () => {
      const before = await callerReferenceOf({ productId: productA, requestedAt }, '17');
      const afterRedisLoss = await callerReferenceOf({ productId: productA, requestedAt }, '1');
      assert.equal(afterRedisLoss, before);
    },
  );

  it(
    'differs for two changes, even when a Redis without its data reuses the job id',
    { todo: 'BUG-003: two changes run as job 1 get the same reference' },
    async () => {
      // Job 1 before the data loss, and job 1 again after it, for another product.
      const first = await callerReferenceOf({ productId: productA, requestedAt }, '1');
      const second = await callerReferenceOf(
        { productId: productB, requestedAt: new Date(requestedAt.getTime() + 60_000) },
        '1',
      );
      assert.notEqual(second, first, 'CloudFront would answer InvalidationBatchAlreadyExists');
    },
  );
});
