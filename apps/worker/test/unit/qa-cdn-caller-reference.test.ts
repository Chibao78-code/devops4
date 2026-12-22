// QA suite for the CloudFront step of cdn-invalidation (S1-07): docs/qa/test-cases-sprint-1.md
// TC-S1-07-07, spec BR-P85 and BR-P86, TL decision D33: "CloudFront CallerReference =
// flashmart-cdn-{product_id}-{requested_at as epoch ms}: unique per change and stable across retries of
// the same job, also after Redis loses its data". BUG-003: the reference was flashmart-cdn-{job id}.
// Since the fix (8aeb294) invalidateProduct no longer receives the BullMQ job, so these unit cases
// check the reference built from the change; the job id side (a Redis that lost its data numbers new
// jobs from 1 again) runs through BullMQ in ../integration/qa-cdn-caller-reference.test.ts.
// No AWS call: the fake CloudFront client of ../fake-web.ts records the commands.
import { cdnInvalidationJob } from '@flashmart/jobs';
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { invalidateProduct } from '../../src/jobs/cdn-invalidation.ts';
import { fakeCloudFront, startFakeWeb, type FakeWeb } from '../fake-web.ts';
import { memoryLogger, testMetrics } from '../helpers.ts';

const productA = '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77';
const productB = 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c';
const firstAttempt = { number: 1, max: 5, willRetry: true };
const lastAttempt = { number: 5, max: 5, willRetry: false };

const servers: FakeWeb[] = [];
after(() => Promise.all(servers.map((server) => server.close())));

/** CallerReference sent to CloudFront for one change, in attempt `attempt` of its job. */
async function callerReferenceOf(
  change: { productId: string; requestedAt: Date },
  attempt = firstAttempt,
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
    attempt,
  );
  assert.equal(cloudfront.commands.length, 1, 'one CreateInvalidation per attempt');
  return cloudfront.commands[0]?.input.InvalidationBatch?.CallerReference;
}

describe('CloudFront CallerReference (TC-S1-07-07, BR-P86, D33)', () => {
  const requestedAt = new Date('2027-01-05T09:30:12.345Z');

  it('is flashmart-cdn-{product_id}-{requested_at in epoch ms}', async () => {
    const reference = await callerReferenceOf({ productId: productA, requestedAt });
    assert.equal(reference, `flashmart-cdn-${productA}-${requestedAt.getTime()}`);
    assert.equal(reference, 'flashmart-cdn-6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77-1799141412345');
  });

  it('stays the same on every attempt of one change', async () => {
    const first = await callerReferenceOf({ productId: productA, requestedAt }, firstAttempt);
    const last = await callerReferenceOf({ productId: productA, requestedAt }, lastAttempt);
    assert.equal(last, first);
  });

  it('differs for two changes: another product at the same moment, or the same product 1 ms later', async () => {
    const base = await callerReferenceOf({ productId: productA, requestedAt });
    const otherProduct = await callerReferenceOf({ productId: productB, requestedAt });
    const later = await callerReferenceOf({
      productId: productA,
      requestedAt: new Date(requestedAt.getTime() + 1),
    });
    assert.equal(new Set([base, otherProduct, later]).size, 3, 'three changes, three references');
  });
});
