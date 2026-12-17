import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import { callbackSchema, verifySignature } from '../../src/payments.ts';

const secret = 'unit-test-secret-0123456789abcdef0123';
const body = Buffer.from('{"provider_txn_id":"pm_1","amount_vnd":100}');
const good = createHmac('sha256', secret).update(body).digest('hex');

describe('verifySignature (S1-05)', () => {
  it('accepts the HMAC-SHA256 of the raw body, in either hex case', () => {
    assert.equal(verifySignature(body, good, secret), true);
    assert.equal(verifySignature(body, good.toUpperCase(), secret), true);
  });

  it('rejects a missing, malformed, truncated or wrong signature', () => {
    for (const signature of [undefined, '', 'zz', good.slice(0, 63), `${good}00`, 'g'.repeat(64)]) {
      assert.equal(verifySignature(body, signature, secret), false, String(signature));
    }
    const other = createHmac('sha256', 'another-secret-0123456789abcdef012').update(body);
    assert.equal(verifySignature(body, other.digest('hex'), secret), false);
  });

  it('rejects a body changed by one byte', () => {
    const tampered = Buffer.from(body.toString().replace('100', '1'));
    assert.equal(verifySignature(tampered, good, secret), false);
  });
});

describe('callbackSchema', () => {
  const valid = {
    provider_txn_id: 'pm_6f1c2a9e',
    session_id: 's1',
    order_id: '6F1C2A9E-3B7D-4C1E-9A55-2D8E4B1F0C77',
    amount_vnd: 4_990_000,
    status: 'succeeded',
    occurred_at: '2027-01-05T09:30:12.345Z',
  };

  it('accepts a gateway callback and lower-cases the order id', () => {
    assert.equal(callbackSchema.parse(valid).order_id, '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77');
  });

  it('rejects unknown statuses, bad amounts and bad timestamps', () => {
    for (const change of [
      { status: 'refunded' },
      { amount_vnd: 0 },
      { amount_vnd: 1.5 },
      { occurred_at: 'yesterday' },
      { provider_txn_id: 'has space' },
    ]) {
      assert.equal(callbackSchema.safeParse({ ...valid, ...change }).success, false);
    }
  });
});
