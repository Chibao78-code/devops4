// QA suite, BUG-003 through BullMQ (docs/qa/test-cases-sprint-1.md TC-S1-07-07, spec BR-P86, TL
// decision D33): the CloudFront CallerReference must follow the change, not the BullMQ job id. A Redis
// that lost its data numbers new jobs from 1 again: with flashmart-cdn-{job id}, a new change run as
// job 1 got the reference of an old invalidation and CloudFront kept the old one (BUG-003, 3771c23).
// The real worker app consumes cdn-invalidation from Redis database 15 in CDN_INVALIDATION_MODE
// cloudfront, with a fake web and a fake CloudFront client (no AWS call). "Redis lost its data" is a
// flush of database 15 between two worker processes.
import { cdnInvalidationJob } from '@flashmart/jobs';
import { Redis } from 'ioredis';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { fakeCloudFront, startFakeWeb, type FakeWeb } from '../fake-web.ts';
import { clearTestRedis, startWorker, TEST_REDIS_URL, waitFor } from './harness.ts';

const productA = '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77';
const productB = 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c';

let redis: Redis;
let web: FakeWeb;

before(async () => {
  redis = new Redis(TEST_REDIS_URL);
  web = await startFakeWeb([200]);
});
after(async () => {
  await clearTestRedis(redis);
  await redis.quit();
  await web.close();
});

type Change = { productId: string; requestedAt: Date };

/** Runs `changes` as cdn-invalidation jobs on a new worker process; job id and CallerReference of each. */
async function runChanges(changes: Change[]): Promise<{ jobId: string; reference: string }[]> {
  const cloudfront = fakeCloudFront('ok');
  const worker = await startWorker({
    consume: ['cdn-invalidation'],
    cloudfront,
    settings: {
      CDN_INVALIDATION_MODE: 'cloudfront',
      CLOUDFRONT_DISTRIBUTION_ID: 'E1A2SI6ABUP8J5',
      WEB_REVALIDATE_URL: web.url,
    },
  });
  try {
    const jobIds: string[] = [];
    for (const change of changes) {
      const job = cdnInvalidationJob({ ...change, reason: 'product_updated' });
      const added = await worker.app.queues['cdn-invalidation'].add(job.name, job.data, job.opts);
      jobIds.push(String(added.id));
    }
    // Concurrency 1 (packages/jobs CONCURRENCY): the commands come in the order of the jobs.
    await waitFor(
      `${changes.length} CreateInvalidation calls`,
      () => (cloudfront.commands.length >= changes.length ? true : undefined),
      15_000,
    );
    return jobIds.map((jobId, i) => ({
      jobId,
      reference: cloudfront.commands[i]?.input.InvalidationBatch?.CallerReference ?? '',
    }));
  } finally {
    await worker.close();
  }
}

describe('CloudFront CallerReference when Redis lost its data (TC-S1-07-07, BUG-003, D33)', () => {
  it('keeps one reference per change across job ids, and two changes run as job 1 get two references', async () => {
    const changeA = { productId: productA, requestedAt: new Date('2027-01-05T09:30:12.345Z') };
    const changeB = { productId: productB, requestedAt: new Date('2027-01-05T09:31:00.000Z') };

    await clearTestRedis(redis);
    const [beforeLoss] = await runChanges([changeA]);
    // Redis loses its data; a new worker process starts on the empty Redis.
    await clearTestRedis(redis);
    const [newChange, sameChangeAgain] = await runChanges([changeB, changeA]);

    // The precondition of BUG-003: the job ids start again from 1.
    assert.deepEqual(
      [beforeLoss?.jobId, newChange?.jobId, sameChangeAgain?.jobId],
      ['1', '1', '2'],
    );
    assert.equal(beforeLoss?.reference, `flashmart-cdn-${productA}-1799141412345`);
    assert.equal(newChange?.reference, `flashmart-cdn-${productB}-1799141460000`);
    assert.notEqual(newChange?.reference, beforeLoss?.reference, 'job 1 twice, two changes');
    assert.equal(sameChangeAgain?.reference, beforeLoss?.reference, 'one change, jobs 1 and 2');
  });
});
