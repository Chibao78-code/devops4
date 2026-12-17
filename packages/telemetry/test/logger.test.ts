import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runWithRequestContext } from '../src/context.ts';
import { memoryLogger } from './helpers.ts';

describe('createLogger', () => {
  it('writes the fields of architecture.md section 7.3', () => {
    const { logger, lines } = memoryLogger();
    logger.info({ order_id: 'b7e0c3d2' }, 'order.created');

    const [line] = lines();
    assert.equal(line?.['level'], 'info');
    assert.equal(line?.['service'], 'test-service');
    assert.equal(line?.['env'], 'local');
    assert.equal(line?.['version'], '1.2.3');
    assert.equal(line?.['msg'], 'order.created');
    assert.equal(line?.['order_id'], 'b7e0c3d2');
    assert.match(String(line?.['time']), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('adds request_id from the request context', async () => {
    const { logger, lines } = memoryLogger();
    await runWithRequestContext({ requestId: 'req-1' }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      logger.info('inside');
    });
    logger.info('outside');

    const [inside, outside] = lines();
    assert.equal(inside?.['request_id'], 'req-1');
    assert.equal(outside?.['request_id'], undefined);
  });

  it('lets an explicit request_id win over the context', () => {
    const { logger, lines } = memoryLogger();
    runWithRequestContext({ requestId: 'from-context' }, () => {
      logger.info({ request_id: 'explicit' }, 'x');
    });
    assert.equal(lines()[0]?.['request_id'], 'explicit');
    assert.equal(JSON.stringify(lines()[0]).match(/request_id/g)?.length, 1);
  });

  it('redacts credentials and personal data', () => {
    const { logger, lines } = memoryLogger();
    logger.info(
      {
        req: { headers: { authorization: 'Bearer abc', cookie: 'sid=1', accept: 'text/html' } },
        admin: { username: 'admin', password: 'hunter2' },
        customer: { email: 'user@example.com', phone: '0900000000' },
        callback: { signature: 'deadbeef' },
        session: { token: 'tok' },
        email: 'top@example.com',
      },
      'redaction',
    );
    const text = JSON.stringify(lines()[0]);
    for (const secret of [
      'Bearer abc',
      'sid=1',
      'hunter2',
      'user@example.com',
      '0900000000',
      'deadbeef',
      'tok"',
      'top@example.com',
    ]) {
      assert.ok(!text.includes(secret), `${secret} leaked: ${text}`);
    }
    assert.ok(text.includes('text/html'));
    assert.ok(text.includes('"username":"admin"'));
  });

  it('serializes errors with type, message and stack', () => {
    const { logger, lines } = memoryLogger();
    class PaymentTimeout extends Error {
      override name = 'PaymentTimeout';
    }
    logger.error({ err: new PaymentTimeout('gateway took 10s') }, 'payment failed');
    const err = lines()[0]?.['err'] as Record<string, unknown>;
    assert.equal(err['type'], 'PaymentTimeout');
    assert.equal(err['message'], 'gateway took 10s');
    assert.match(String(err['stack']), /gateway took 10s/);
  });

  it('respects the level', () => {
    const { logger, lines } = memoryLogger('warn');
    logger.info('hidden');
    logger.warn('shown');
    assert.deepEqual(
      lines().map((line) => line['msg']),
      ['shown'],
    );
  });
});
