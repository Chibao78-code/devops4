import { UnrecoverableError } from 'bullmq';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { jobProcessor } from '../../src/runner.ts';
import { fakeJob, memoryLogger, seriesValue, testMetrics } from '../helpers.ts';

const orderId = 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c';
const requestId = '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77';

function setup() {
  const log = memoryLogger();
  const { metrics, workerMetrics } = testMetrics();
  const count = (queue: string, status: string) =>
    seriesValue(metrics, 'flashmart_queue_job_duration_seconds_count', { queue, status });
  return { log, deps: { logger: log.logger, metrics: workerMetrics }, count };
}

describe('jobProcessor (BR-P61, BR-P64, BR-P65)', () => {
  it('writes one job.completed line and one completed observation, all in the request context', async () => {
    const { log, deps, count } = setup();
    const process = jobProcessor(
      'order-expiry',
      (payload) => {
        log.logger.info({ event: 'order.expired', order_id: payload.order_id }, 'order.expired');
        return Promise.resolve({ result: 'expired' });
      },
      deps,
    );
    const result = await process(
      fakeJob({ order_id: orderId, request_id: requestId }, { attempts: 10, id: orderId }),
    );
    assert.deepEqual(result, { result: 'expired' });

    const [inside, done] = log.lines();
    assert.equal(inside?.['request_id'], requestId, 'handler lines carry the request id');
    assert.equal(done?.['event'], 'job.completed');
    assert.equal(done?.['msg'], 'job.completed');
    assert.equal(done?.['level'], 'info');
    assert.equal(done?.['request_id'], requestId);
    assert.equal(done?.['queue'], 'order-expiry');
    assert.equal(done?.['job_id'], orderId);
    assert.equal(done?.['attempt'], 1);
    assert.equal(done?.['result'], 'expired');
    assert.equal(typeof done?.['duration_ms'], 'number');
    assert.equal(log.lines().length, 2);
    assert.equal(await count('order-expiry', 'completed'), 1);
    assert.equal(await count('order-expiry', 'retried'), 0);
  });

  it('logs order_not_found and order_not_paid as warn, business-metrics successes as debug', async () => {
    const { log, deps } = setup();
    await jobProcessor(
      'order-paid',
      () => Promise.resolve({ result: 'order_not_paid' }),
      deps,
    )(fakeJob({ order_id: orderId }, { attempts: 5 }));
    await jobProcessor(
      'business-metrics',
      () => Promise.resolve({ result: 'refreshed' }),
      deps,
    )(fakeJob({}));
    const levels = log.events('job.completed').map((line) => [line['queue'], line['level']]);
    assert.deepEqual(levels, [
      ['order-paid', 'warn'],
      ['business-metrics', 'debug'],
    ]);
  });

  it('counts a failure with attempts left as retried and the last one as failed', async () => {
    const { log, deps, count } = setup();
    const process = jobProcessor('email', () => Promise.reject(new Error('smtp down')), deps);
    const email = {
      kind: 'order_confirmation',
      order_id: orderId,
      message_id: `<order-confirmation-${orderId}@flashmart.test>`,
      to: 'customer@flashmart.test',
      subject: 's',
      text: 't',
    };
    await assert.rejects(process(fakeJob(email, { attempts: 8, attemptsMade: 0 })), /smtp down/);
    await assert.rejects(process(fakeJob(email, { attempts: 8, attemptsMade: 7 })), /smtp down/);

    const [first, last] = log.events('job.failed');
    assert.equal(first?.['level'], 'warn');
    assert.equal(first?.['will_retry'], true);
    assert.equal(first?.['attempt'], 1);
    assert.equal(first?.['max_attempts'], 8);
    assert.equal((first?.['err'] as { message: string }).message, 'smtp down');
    assert.equal(last?.['level'], 'error');
    assert.equal(last?.['will_retry'], false);
    assert.equal(last?.['attempt'], 8);
    assert.equal(await count('email', 'retried'), 1);
    assert.equal(await count('email', 'failed'), 1);
    assert.equal(await count('email', 'completed'), 0);
  });

  it('fails a bad payload at once with UnrecoverableError, without logging its values', async () => {
    const { log, deps, count } = setup();
    let called = false;
    const process = jobProcessor(
      'email',
      () => {
        called = true;
        return Promise.resolve({ result: 'sent' });
      },
      deps,
    );
    const job = fakeJob(
      { kind: 'order_confirmation', order_id: orderId, to: 'someone@example.com' },
      { attempts: 8 },
    );
    await assert.rejects(process(job), UnrecoverableError);
    assert.equal(called, false);
    const [failed] = log.events('job.failed');
    assert.equal(failed?.['will_retry'], false, 'an unrecoverable error is never retried');
    assert.equal(failed?.['level'], 'error');
    assert.doesNotMatch(JSON.stringify(log.lines()), /someone@example\.com/);
    assert.equal(await count('email', 'failed'), 1);
  });

  it('runs without a request context when the payload has no request id', async () => {
    const { log, deps } = setup();
    await jobProcessor(
      'order-expiry',
      () => Promise.resolve({ result: 'not_pending' }),
      deps,
    )(fakeJob({ order_id: orderId }, { attempts: 10 }));
    assert.equal(log.lines()[0]?.['request_id'], undefined);
  });
});
