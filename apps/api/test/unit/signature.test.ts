import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  attemptFrom,
  callbackSchema,
  SIGNATURE_WINDOW_SECONDS,
  verifyCallbackSignature,
} from '../../src/payments.ts';

// The cross-check example of spec section 4.2 (fake key, documentation and unit tests only).
const VECTOR = {
  key: 'a'.repeat(32),
  timestamp: '1799141413',
  body: Buffer.from(
    '{"provider_txn_id":"txn_0123456789abcdef0123456789abcdef","session_id":"3f1d2c4b-5a69-4e7f-8a1b-2c3d4e5f6a7b","order_id":"b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c","status":"succeeded","amount_vnd":1990000,"completed_at":"2027-01-05T09:30:12.345Z"}',
  ),
  signature: 'sha256=38410deeb240a2a4814236cb0755aacce5f07c8482099f079e647c36e9dcbf63',
  bodyOnly: 'sha256=0924f62bd991ddeaea9affff1416dfd6c6289380d9f13510ad9d7c0b33c77b7f',
};
const NOW = Number(VECTOR.timestamp);

function verify(
  headers: { timestamp?: string | undefined; signature?: string | undefined },
  body = VECTOR.body,
  now = NOW,
) {
  return verifyCallbackSignature(
    body,
    { timestamp: headers.timestamp, signature: headers.signature },
    VECTOR.key,
    now,
  );
}

const sign = (timestamp: string, body: Buffer, key = VECTOR.key) =>
  `sha256=${createHmac('sha256', key).update(`${timestamp}.`).update(body).digest('hex')}`;

describe('verifyCallbackSignature (BR-P21 to BR-P24, AC-S1-05-12)', () => {
  it('accepts the spec example and refuses its body-only signature', () => {
    assert.deepEqual(verify({ timestamp: VECTOR.timestamp, signature: VECTOR.signature }), {
      ok: true,
    });
    assert.deepEqual(verify({ timestamp: VECTOR.timestamp, signature: VECTOR.bodyOnly }), {
      ok: false,
      reason: 'signature_mismatch',
    });
  });

  it('names a missing header', () => {
    for (const headers of [
      { signature: VECTOR.signature },
      { timestamp: VECTOR.timestamp },
      {},
      { timestamp: '', signature: VECTOR.signature },
    ]) {
      assert.deepEqual(
        verify(headers),
        { ok: false, reason: 'missing_header' },
        JSON.stringify(headers),
      );
    }
  });

  it('names a malformed header: no sha256= prefix, upper-case hex, wrong length, bad timestamp', () => {
    const hex = VECTOR.signature.slice('sha256='.length);
    for (const headers of [
      { timestamp: VECTOR.timestamp, signature: hex },
      { timestamp: VECTOR.timestamp, signature: `sha256=${hex.toUpperCase()}` },
      { timestamp: VECTOR.timestamp, signature: `SHA256=${hex}` },
      { timestamp: VECTOR.timestamp, signature: VECTOR.signature.slice(0, -1) },
      { timestamp: VECTOR.timestamp, signature: `${VECTOR.signature}0` },
      { timestamp: VECTOR.timestamp, signature: `${VECTOR.signature}, ${VECTOR.signature}` },
      { timestamp: `${VECTOR.timestamp}.5`, signature: VECTOR.signature },
      { timestamp: '-1799141413', signature: VECTOR.signature },
      { timestamp: '1'.repeat(13), signature: VECTOR.signature },
    ]) {
      assert.deepEqual(
        verify(headers),
        { ok: false, reason: 'malformed_header' },
        JSON.stringify(headers),
      );
    }
  });

  it('accepts a timestamp up to 300 s away in either direction, not 301 (BR-P23 step 3)', () => {
    const headers = { timestamp: VECTOR.timestamp, signature: VECTOR.signature };
    assert.equal(SIGNATURE_WINDOW_SECONDS, 300);
    for (const now of [NOW - 300, NOW + 300]) {
      assert.deepEqual(verify(headers, VECTOR.body, now), { ok: true }, String(now - NOW));
    }
    for (const now of [NOW - 301, NOW + 301]) {
      assert.deepEqual(
        verify(headers, VECTOR.body, now),
        { ok: false, reason: 'timestamp_out_of_window' },
        String(now - NOW),
      );
    }
  });

  it('signs the timestamp: a fresh timestamp on an old signature is a mismatch (BR-P20)', () => {
    const later = String(NOW + 60);
    assert.deepEqual(
      verify({ timestamp: later, signature: VECTOR.signature }, VECTOR.body, NOW + 60),
      {
        ok: false,
        reason: 'signature_mismatch',
      },
    );
    assert.deepEqual(
      verify({ timestamp: later, signature: sign(later, VECTOR.body) }, VECTOR.body, NOW + 60),
      { ok: true },
    );
  });

  it('refuses another key and a body changed by one byte', () => {
    const otherKey = sign(VECTOR.timestamp, VECTOR.body, 'b'.repeat(32));
    assert.deepEqual(verify({ timestamp: VECTOR.timestamp, signature: otherKey }), {
      ok: false,
      reason: 'signature_mismatch',
    });
    const tampered = Buffer.from(VECTOR.body.toString().replace('1990000', '1990001'));
    assert.deepEqual(
      verify({ timestamp: VECTOR.timestamp, signature: VECTOR.signature }, tampered),
      {
        ok: false,
        reason: 'signature_mismatch',
      },
    );
  });
});

describe('callbackSchema (spec section 4.1, BR-P30)', () => {
  const valid = JSON.parse(VECTOR.body.toString()) as Record<string, unknown>;

  it('accepts the spec example, lower-cases the ids and drops unknown fields', () => {
    const parsed = callbackSchema.parse({
      ...valid,
      order_id: String(valid['order_id']).toUpperCase(),
      extra: 'ignored',
    });
    assert.equal(parsed.order_id, 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c');
    assert.equal('extra' in parsed, false);
    assert.deepEqual(callbackSchema.parse(valid), valid);
  });

  it('refuses wrong statuses, amounts, ids and timestamps', () => {
    const withoutCompletedAt: Record<string, unknown> = { ...valid };
    delete withoutCompletedAt['completed_at'];
    for (const body of [
      { ...valid, status: 'paid' },
      { ...valid, amount_vnd: 0 },
      { ...valid, amount_vnd: 1.5 },
      { ...valid, amount_vnd: 2_147_483_648 },
      { ...valid, amount_vnd: '1990000' },
      { ...valid, provider_txn_id: 'pm_6f1c2a9e' },
      { ...valid, provider_txn_id: 'txn_0123456789ABCDEF0123456789ABCDEF' },
      { ...valid, session_id: 'session-1' },
      { ...valid, order_id: 'not-a-uuid' },
      { ...valid, completed_at: 'yesterday' },
      { ...valid, completed_at: '2027-01-05T16:30:12.345+07:00' },
      withoutCompletedAt,
    ]) {
      assert.equal(callbackSchema.safeParse(body).success, false, JSON.stringify(body));
    }
  });
});

describe('attemptFrom', () => {
  it('reads X-Callback-Attempt only when it is a small number', () => {
    assert.equal(attemptFrom('2'), 2);
    assert.equal(attemptFrom(undefined), undefined);
    assert.equal(attemptFrom('two'), undefined);
    assert.equal(attemptFrom('1000'), undefined);
  });
});
