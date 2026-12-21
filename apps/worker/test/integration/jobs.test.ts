// Retries, failure events and job metrics of the e-mail and cdn-invalidation queues, run by real
// BullMQ workers on Redis database 15 (spec sections 6.4, 6.5, 6.7).
import {
  cdnInvalidationJob,
  confirmationEmailJob,
  type JobSpec,
  type QueueName,
} from '@flashmart/jobs';
import type { JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { callerReference } from '../../src/jobs/cdn-invalidation.ts';
import { createMailer, type Mailer } from '../../src/jobs/email.ts';
import { closedPortUrl, fakeCloudFront, startFakeWeb, type FakeWeb } from '../fake-web.ts';
import { seriesValue } from '../helpers.ts';
import {
  clearTestRedis,
  mailpitHeaders,
  mailpitMessages,
  prepareDatabase,
  startWorker,
  TEST_REDIS_URL,
  TEST_REVALIDATE_TOKEN,
  TEST_SMTP_HOST,
  TEST_SMTP_PORT,
  waitFor,
  type TestWorker,
} from './harness.ts';

let redis: Redis;
let worker: TestWorker | undefined;
let web: FakeWeb | undefined;

before(async () => {
  redis = new Redis(TEST_REDIS_URL);
  await prepareDatabase();
});
beforeEach(() => clearTestRedis(redis));
afterEach(async () => {
  await worker?.close();
  worker = undefined;
  await web?.close();
  web = undefined;
});
after(() => redis.quit());

/** Quick retries, so a test sees every attempt of a job within a second. */
const fastRetries = (attempts: number): JobsOptions => ({
  attempts,
  backoff: { type: 'fixed', delay: 20 },
});

async function add<Q extends QueueName>(
  running: TestWorker,
  job: JobSpec<Q>,
  opts: JobsOptions = {},
): Promise<string> {
  const added = await running.app.queues[job.queue].add(job.name, job.data, {
    ...job.opts,
    ...opts,
  });
  return String(added.id);
}

function finished(running: TestWorker, queue: QueueName, id: string): Promise<string> {
  return waitFor(`job ${id} to finish`, async () => {
    const state = await running.app.queues[queue].getJobState(id);
    return state === 'completed' || state === 'failed' ? state : undefined;
  });
}

const durationCount = (running: TestWorker, queue: string, status: string) =>
  seriesValue(running.metrics, 'flashmart_queue_job_duration_seconds_count', { queue, status });

function emailFor(orderId: string): JobSpec<'email'> {
  return confirmationEmailJob({
    orderId,
    to: 'customer@flashmart.test',
    subject: `FlashMart: đơn hàng ${orderId} đã thanh toán`,
    text: 'Email giả lập, không có giao dịch thật.',
  });
}

describe('email while Mailpit is down (BR-P81; AC-S1-07-06)', () => {
  it('logs email.failed with ECONNREFUSED on every attempt and fails the job after the last one', async () => {
    const closed = new URL(await closedPortUrl('/'));
    worker = await startWorker({
      consume: ['email'],
      mailer: createMailer({ SMTP_HOST: closed.hostname, SMTP_PORT: Number(closed.port) }),
    });
    const orderId = randomUUID();
    const id = await add(worker, emailFor(orderId), fastRetries(3));
    assert.equal(await finished(worker, 'email', id), 'failed');

    const failures = worker.log.events('email.failed');
    assert.deepEqual(
      failures.map((line) => [
        line['attempt'],
        line['will_retry'],
        line['level'],
        line['error_code'],
      ]),
      [
        [1, true, 'warn', 'ECONNREFUSED'],
        [2, true, 'warn', 'ECONNREFUSED'],
        [3, false, 'error', 'ECONNREFUSED'],
      ],
    );
    assert.equal(failures[0]?.['order_id'], orderId);
    assert.equal(await durationCount(worker, 'email', 'retried'), 2);
    assert.equal(await durationCount(worker, 'email', 'failed'), 1);
    const [lastJobFailed] = worker.log.events('job.failed').slice(-1);
    assert.equal(lastJobFailed?.['will_retry'], false);
    assert.equal(lastJobFailed?.['level'], 'error');
  });

  it('sends the message once Mailpit is back, before the attempts run out', async () => {
    const closed = new URL(await closedPortUrl('/'));
    let calls = 0;
    // The first attempt finds SMTP down, the next one finds Mailpit back.
    const mailer: Mailer = {
      sendMail(message) {
        calls += 1;
        const port = calls === 1 ? Number(closed.port) : TEST_SMTP_PORT;
        return createMailer({ SMTP_HOST: TEST_SMTP_HOST, SMTP_PORT: port }).sendMail(message);
      },
      close: () => undefined,
    };
    worker = await startWorker({ consume: ['email'], mailer });
    const orderId = randomUUID();
    const id = await add(worker, emailFor(orderId), fastRetries(8));
    assert.equal(await finished(worker, 'email', id), 'completed');
    assert.equal(worker.log.events('email.failed').length, 1);
    const [sent] = worker.log.events('email.sent');
    assert.equal(sent?.['attempt'], 2);

    const messages = await waitFor('the message in Mailpit', async () => {
      const found = await mailpitMessages(`order-confirmation-${orderId}@flashmart.test`);
      return found.length > 0 ? found : undefined;
    });
    assert.equal(messages.length, 1);
    const headers = await mailpitHeaders(messages[0]?.ID ?? '');
    assert.deepEqual(headers['Message-Id'], [`<order-confirmation-${orderId}@flashmart.test>`]);
  });
});

describe('cdn-invalidation through BullMQ (BR-P84 to BR-P86; AC-S1-07-07, AC-S1-07-08)', () => {
  const productId = randomUUID();
  const change = () =>
    cdnInvalidationJob({ productId, reason: 'product_updated', requestedAt: new Date() });

  it('revalidates then logs the paths; a 500 from web fails step nextjs_revalidate and retries', async () => {
    web = await startFakeWeb([200, 500]);
    worker = await startWorker({
      consume: ['cdn-invalidation'],
      settings: { WEB_REVALIDATE_URL: web.url },
    });
    const first = await add(worker, change());
    assert.equal(await finished(worker, 'cdn-invalidation', first), 'completed');
    assert.deepEqual(web.requests[0]?.body, { tags: [`product:${productId}`] });
    assert.equal(web.requests[0]?.authorization, `Bearer ${TEST_REVALIDATE_TOKEN}`);
    const [succeeded] = worker.log.events('cdn.invalidation.succeeded');
    assert.equal(succeeded?.['mode'], 'log');
    assert.equal(succeeded?.['paths_count'], 4);

    const second = await add(worker, change());
    const failed = await waitFor(
      'the failed attempt',
      () => worker?.log.events('cdn.invalidation.failed')[0],
    );
    assert.equal(failed['step'], 'nextjs_revalidate');
    assert.equal(failed['error_code'], 'http_500');
    assert.equal(failed['will_retry'], true);
    assert.equal(await worker.app.queues['cdn-invalidation'].getJobState(second), 'delayed');
  });

  it('retries AccessDenied with the same CallerReference until the job fails (GD-4)', async () => {
    web = await startFakeWeb([200]);
    const cloudfront = fakeCloudFront('denied');
    worker = await startWorker({
      consume: ['cdn-invalidation'],
      settings: {
        WEB_REVALIDATE_URL: web.url,
        CDN_INVALIDATION_MODE: 'cloudfront',
        CLOUDFRONT_DISTRIBUTION_ID: 'E1A2SI6ABUP8J5',
      },
      cloudfront,
    });
    const job = change();
    const id = await add(worker, job, fastRetries(5));
    assert.equal(await finished(worker, 'cdn-invalidation', id), 'failed');

    const failures = worker.log.events('cdn.invalidation.failed');
    assert.equal(failures.length, 5);
    for (const line of failures) {
      assert.equal(line['step'], 'cloudfront');
      assert.equal(line['error_code'], 'AccessDenied');
    }
    assert.deepEqual(
      failures.map((line) => line['will_retry']),
      [true, true, true, true, false],
    );
    const references = new Set(
      cloudfront.commands.map((command) => command.input.InvalidationBatch?.CallerReference),
    );
    // D33: from the change, never from the BullMQ job id.
    assert.deepEqual(
      [...references],
      [`flashmart-cdn-${productId}-${Date.parse(job.data.requested_at)}`],
    );
    assert.equal(callerReference(job.data), [...references][0]);
    assert.equal(web.requests.length, 5, 'step 1 runs again on every attempt');
  });
});

describe('job duration statuses (BR-P65; AC-S1-07-11)', () => {
  it('counts retried then completed for a job that recovers, retried and failed for one that does not', async () => {
    web = await startFakeWeb([500, 200, 500]);
    worker = await startWorker({
      consume: ['cdn-invalidation'],
      settings: { WEB_REVALIDATE_URL: web.url },
    });
    const job = () =>
      cdnInvalidationJob({ productId: randomUUID(), reason: 'manual', requestedAt: new Date() });

    const recovers = await add(worker, job(), fastRetries(5));
    assert.equal(await finished(worker, 'cdn-invalidation', recovers), 'completed');
    assert.equal(await durationCount(worker, 'cdn-invalidation', 'retried'), 1);
    assert.equal(await durationCount(worker, 'cdn-invalidation', 'completed'), 1);

    const fails = await add(worker, job(), fastRetries(3));
    assert.equal(await finished(worker, 'cdn-invalidation', fails), 'failed');
    assert.equal(await durationCount(worker, 'cdn-invalidation', 'retried'), 1 + 2);
    assert.equal(await durationCount(worker, 'cdn-invalidation', 'failed'), 1);
    assert.equal(await durationCount(worker, 'cdn-invalidation', 'completed'), 1);

    // One finishing line per attempt: 2 attempts for the first job, 3 for the second.
    const finishing = [
      ...worker.log.events('job.completed'),
      ...worker.log.events('job.failed'),
    ].filter((line) => line['queue'] === 'cdn-invalidation');
    assert.equal(finishing.length, 5);
  });
});
