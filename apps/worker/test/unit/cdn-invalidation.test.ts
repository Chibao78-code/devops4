import { cdnInvalidationJob } from '@flashmart/jobs';
import { runWithRequestContext } from '@flashmart/telemetry';
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import {
  callerReference,
  cdnPaths,
  invalidateProduct,
  type CdnInvalidationDeps,
} from '../../src/jobs/cdn-invalidation.ts';
import { closedPortUrl, fakeCloudFront, startFakeWeb, type FakeWeb } from '../fake-web.ts';
import { memoryLogger, seriesValue, testMetrics } from '../helpers.ts';

const productId = '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77';
const token = 'revalidate-token-0123456789';
const { data: change } = cdnInvalidationJob({
  productId,
  reason: 'product_updated',
  requestedAt: new Date(Date.now() - 1_000),
});
const retrying = { number: 1, max: 5, willRetry: true };

const servers: FakeWeb[] = [];
after(() => Promise.all(servers.map((server) => server.close())));

async function setup(statuses: number[], mode: 'log' | 'cloudfront' = 'log', denied = false) {
  const web = await startFakeWeb(statuses);
  servers.push(web);
  const log = memoryLogger();
  const { metrics } = testMetrics();
  const cloudfront = fakeCloudFront(denied ? 'denied' : 'ok');
  const deps: CdnInvalidationDeps = {
    metrics,
    logger: log.logger,
    revalidateUrl: web.url,
    revalidateToken: token,
    mode,
    distributionId: mode === 'cloudfront' ? 'E1A2SI6ABUP8J5' : undefined,
    cloudfront: mode === 'cloudfront' ? cloudfront : undefined,
  };
  return { web, log, metrics, cloudfront, deps };
}

describe('cdn-invalidation, log mode (BR-P84, BR-P85; AC-S1-07-07)', () => {
  it('revalidates the product tag with the token, then logs the four paths', async () => {
    const { web, log, metrics, deps } = await setup([200]);
    const result = await runWithRequestContext({ requestId: 'admin-req-1' }, () =>
      invalidateProduct(deps, change, retrying),
    );
    assert.deepEqual(result, { result: 'invalidated' });
    assert.deepEqual(web.requests, [
      {
        authorization: `Bearer ${token}`,
        requestId: 'admin-req-1',
        body: { tags: [`product:${productId}`] },
      },
    ]);
    const [succeeded] = log.events('cdn.invalidation.succeeded');
    assert.equal(succeeded?.['mode'], 'log');
    assert.equal(succeeded?.['paths_count'], 4);
    assert.deepEqual(succeeded?.['paths'], cdnPaths(productId));
    assert.equal(succeeded?.['product_id'], productId);
    assert.equal(succeeded?.['reason'], 'product_updated');
    assert.ok(Number(succeeded?.['lag_ms']) >= 1_000);
    assert.doesNotMatch(
      JSON.stringify(log.lines()),
      new RegExp(token),
      'the token is never logged',
    );
    assert.equal(
      await seriesValue(metrics, 'flashmart_http_client_request_duration_seconds_count', {
        target: 'web',
        operation: 'revalidate',
        outcome: 'success',
      }),
      1,
    );
  });

  it('fails at step nextjs_revalidate on any answer but 200, and never reaches step 2', async () => {
    for (const status of [500, 204, 401]) {
      const { log, cloudfront, deps } = await setup([status], 'cloudfront');
      await assert.rejects(invalidateProduct(deps, change, retrying), new RegExp(`HTTP ${status}`));
      const [failed] = log.events('cdn.invalidation.failed');
      assert.equal(failed?.['step'], 'nextjs_revalidate');
      assert.equal(failed?.['error_code'], `http_${status}`);
      assert.equal(failed?.['will_retry'], true);
      assert.equal(failed?.['level'], 'warn');
      assert.equal(cloudfront.commands.length, 0, 'no CloudFront call after a failed step 1');
    }
  });

  it('reports a web that does not answer as a network error', async () => {
    const { log, deps } = await setup([200]);
    const closed = { ...deps, revalidateUrl: await closedPortUrl() };
    await assert.rejects(invalidateProduct(closed, change, retrying));
    assert.equal(log.events('cdn.invalidation.failed')[0]?.['error_code'], 'ECONNREFUSED');
  });
});

describe('cdn-invalidation, cloudfront mode (BR-P85, BR-P86; AC-S1-07-08; TL decision D33)', () => {
  it('creates one invalidation of the four paths with CallerReference flashmart-cdn-<product>-<requested_at>', async () => {
    const { log, cloudfront, deps } = await setup([200], 'cloudfront');
    await invalidateProduct(deps, change, retrying);
    assert.equal(cloudfront.commands.length, 1);
    const reference = `flashmart-cdn-${productId}-${Date.parse(change.requested_at)}`;
    assert.deepEqual(cloudfront.commands[0]?.input, {
      DistributionId: 'E1A2SI6ABUP8J5',
      InvalidationBatch: {
        CallerReference: reference,
        Paths: { Quantity: 4, Items: cdnPaths(productId) },
      },
    });
    assert.equal(callerReference(change), reference);
    const [succeeded] = log.events('cdn.invalidation.succeeded');
    assert.equal(succeeded?.['mode'], 'cloudfront');
    assert.equal(succeeded?.['invalidation_id'], 'I1');
    assert.equal(succeeded?.['paths'], undefined);
  });

  it('gives each change its own CallerReference, from the change and not from the job id', () => {
    const at = (iso: string, id = productId) =>
      callerReference({ product_id: id, requested_at: iso });
    // The same change keeps its reference, also when it is queued again under another job id
    // after Redis lost its data; an offset is the same instant as its UTC form.
    assert.equal(at('2027-01-05T09:30:12.345Z'), at('2027-01-05T16:30:12.345+07:00'));
    assert.equal(at('2027-01-05T09:30:12.345Z'), `flashmart-cdn-${productId}-1799141412345`);
    // Two changes of the same product, or the same time for two products, never share one.
    assert.notEqual(at('2027-01-05T09:30:12.345Z'), at('2027-01-05T09:30:12.346Z'));
    assert.notEqual(
      at('2027-01-05T09:30:12.345Z'),
      at('2027-01-05T09:30:12.345Z', 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c'),
    );
    assert.throws(() => at('not a date'), RangeError);
  });

  it('logs AccessDenied at step cloudfront, warn while retrying and error on the last attempt', async () => {
    const { log, cloudfront, deps } = await setup([200], 'cloudfront', true);
    await assert.rejects(invalidateProduct(deps, change, retrying), { name: 'AccessDenied' });
    await assert.rejects(invalidateProduct(deps, change, { number: 5, max: 5, willRetry: false }), {
      name: 'AccessDenied',
    });
    const failed = log.events('cdn.invalidation.failed');
    assert.deepEqual(
      failed.map((line) => [line['step'], line['error_code'], line['will_retry'], line['level']]),
      [
        ['cloudfront', 'AccessDenied', true, 'warn'],
        ['cloudfront', 'AccessDenied', false, 'error'],
      ],
    );
    const references = cloudfront.commands.map(
      (command) => command.input.InvalidationBatch?.CallerReference,
    );
    assert.deepEqual(
      references,
      [callerReference(change), callerReference(change)],
      'same on every attempt',
    );
  });
});
