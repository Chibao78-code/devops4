import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { classify } from '../src/alert-receiver.ts';

describe('classify', () => {
  it('hides the bot token of a Telegram call', () => {
    assert.deepEqual(classify('/bot123456:secret-token/sendMessage'), {
      kind: 'telegram',
      path: '/bot***/sendMessage',
    });
  });

  it('tells a healthchecks.io ping from a /fail', () => {
    assert.equal(classify('/hc/0b2d6b1c-uuid').kind, 'healthchecks-ping');
    assert.equal(classify('/hc/0b2d6b1c-uuid/fail').kind, 'healthchecks-fail');
  });

  it('records anything else as other', () => {
    assert.equal(classify('/api/v1/write').kind, 'other');
  });
});
