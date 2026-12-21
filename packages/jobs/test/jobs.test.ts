import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  cdnInvalidationJob,
  cdnInvalidationJobSchema,
  confirmationEmailJob,
  emailJobSchema,
  isValidCustomJobId,
  JOB_SCHEMAS,
  MAX_EMAIL_SUBJECT_LENGTH,
  MAX_EMAIL_TEXT_LENGTH,
  orderExpiryJob,
  orderJobSchema,
  orderPaidJob,
} from '../src/index.ts';

const orderId = 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c';
const productId = '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77';
const now = Date.parse('2026-12-21T10:00:00.000Z');

describe('orderExpiryJob (BR-P70)', () => {
  it('uses the order id as job id and delays the job until expires_at', () => {
    const job = orderExpiryJob(
      { id: orderId, expiresAt: new Date(now + 15 * 60_000), requestId: 'req-1' },
      now,
    );
    assert.equal(job.queue, 'order-expiry');
    assert.equal(job.name, 'order-expiry');
    assert.deepEqual(job.data, { order_id: orderId, request_id: 'req-1' });
    assert.equal(job.opts.jobId, orderId);
    assert.equal(job.opts.delay, 15 * 60_000);
    assert.equal(job.opts.attempts, 10);
    assert.deepEqual(job.opts.backoff, { type: 'exponential', delay: 5_000 });
  });

  it('runs at once for an order already past expires_at (reconciliation, BR-P71)', () => {
    const job = orderExpiryJob({ id: orderId, expiresAt: new Date(now - 60_000) }, now);
    assert.equal(job.opts.delay, 0);
  });

  it('leaves out a request id that may not be carried, and refuses a bad order id', () => {
    const job = orderExpiryJob(
      { id: orderId, expiresAt: new Date(now), requestId: 'has spaces' },
      now,
    );
    assert.deepEqual(job.data, { order_id: orderId });
    assert.throws(() => orderExpiryJob({ id: 'not-a-uuid', expiresAt: new Date(now) }, now));
    assert.throws(() => orderExpiryJob({ id: orderId, expiresAt: new Date(Number.NaN) }, now));
  });
});

describe('orderPaidJob (BR-P38)', () => {
  it('runs at once with the order id as job id', () => {
    const job = orderPaidJob({ id: orderId, requestId: 'cb-1' });
    assert.equal(job.queue, 'order-paid');
    assert.deepEqual(job.data, { order_id: orderId, request_id: 'cb-1' });
    assert.equal(job.opts.jobId, orderId);
    assert.equal(job.opts.delay, undefined);
    assert.equal(job.opts.attempts, 5);
  });
});

describe('confirmationEmailJob (BR-P77, section 6.4)', () => {
  const email = { orderId, to: 'customer@flashmart.test', subject: 'Subject', text: 'Body' };

  it('has one job id and one Message-ID per order', () => {
    const job = confirmationEmailJob({ ...email, requestId: 'req-1' });
    assert.equal(job.opts.jobId, `order-confirmation-${orderId}`);
    assert.deepEqual(job.data, {
      kind: 'order_confirmation',
      order_id: orderId,
      request_id: 'req-1',
      message_id: `<order-confirmation-${orderId}@flashmart.test>`,
      to: 'customer@flashmart.test',
      subject: 'Subject',
      text: 'Body',
    });
    assert.equal(job.opts.attempts, 8);
    assert.deepEqual(job.opts.backoff, { type: 'exponential', delay: 10_000 });
  });

  it('refuses a bad address, an empty or too long subject or text', () => {
    const bad = [
      { ...email, to: 'not an address' },
      { ...email, subject: '' },
      { ...email, subject: 'x'.repeat(MAX_EMAIL_SUBJECT_LENGTH + 1) },
      { ...email, text: 'x'.repeat(MAX_EMAIL_TEXT_LENGTH + 1) },
    ];
    for (const input of bad) {
      assert.throws(() => confirmationEmailJob(input), JSON.stringify(input).slice(0, 80));
    }
    assert.doesNotThrow(() =>
      confirmationEmailJob({ ...email, subject: 'x'.repeat(MAX_EMAIL_SUBJECT_LENGTH) }),
    );
  });
});

describe('cdnInvalidationJob (BR-P83, D5)', () => {
  const requestedAt = new Date(now);

  it('lets BullMQ generate the id and runs at once after an admin change', () => {
    const job = cdnInvalidationJob({ productId, reason: 'product_updated', requestedAt }, now);
    assert.equal(job.queue, 'cdn-invalidation');
    assert.equal(job.opts.jobId, undefined);
    assert.equal(job.opts.delay, undefined);
    assert.equal(job.opts.attempts, 5);
    assert.deepEqual(job.data, {
      product_id: productId,
      reason: 'product_updated',
      requested_at: '2026-12-21T10:00:00.000Z',
    });
  });

  it('delays a flash sale invalidation until the sale starts or ends', () => {
    const startsAt = new Date(now + 3_600_000);
    const job = cdnInvalidationJob(
      { productId, reason: 'flash_sale', requestedAt: startsAt, runAt: startsAt },
      now,
    );
    assert.equal(job.opts.delay, 3_600_000);
    assert.equal(job.data.reason, 'flash_sale');
  });

  it('refuses an unknown reason', () => {
    assert.throws(() =>
      cdnInvalidationJob({ productId, reason: 'price' as 'manual', requestedAt }, now),
    );
  });
});

describe('job ids (BR-P62)', () => {
  it('never contain ":" and are never only digits', () => {
    assert.equal(isValidCustomJobId(orderId), true);
    assert.equal(isValidCustomJobId(`order-confirmation-${orderId}`), true);
    assert.equal(isValidCustomJobId('order:1'), false);
    assert.equal(isValidCustomJobId('12345'), false);
    assert.equal(isValidCustomJobId(''), false);
    const ids = [
      orderExpiryJob({ id: orderId, expiresAt: new Date(now) }, now).opts.jobId,
      orderPaidJob({ id: orderId }).opts.jobId,
      confirmationEmailJob({ orderId, to: 'a@flashmart.test', subject: 's', text: 't' }).opts.jobId,
    ];
    for (const id of ids) assert.equal(isValidCustomJobId(String(id)), true, String(id));
  });
});

describe('payload schemas (BR-P61)', () => {
  it('accept the examples of the spec and refuse broken payloads', () => {
    assert.equal(
      orderJobSchema.safeParse({
        order_id: orderId,
        request_id: '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77',
      }).success,
      true,
    );
    assert.equal(orderJobSchema.safeParse({ order_id: orderId }).success, true);
    assert.equal(orderJobSchema.safeParse({}).success, false);
    assert.equal(orderJobSchema.safeParse({ order_id: orderId, request_id: '' }).success, false);
    assert.equal(
      emailJobSchema.safeParse({ kind: 'newsletter', order_id: orderId }).success,
      false,
    );
    assert.equal(
      cdnInvalidationJobSchema.safeParse({
        product_id: productId,
        reason: 'manual',
        requested_at: 'yesterday',
      }).success,
      false,
    );
    assert.equal(JOB_SCHEMAS['business-metrics'].safeParse({}).success, true);
  });
});
