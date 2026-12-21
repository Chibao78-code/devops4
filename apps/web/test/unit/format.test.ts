import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatVietnamTime, formatVnd } from '../../src/lib/format.ts';

describe('formatVnd', () => {
  it('formats VND the Vietnamese way', () => {
    // Intl puts a no-break space (U+00A0) before the currency sign.
    assert.equal(formatVnd(4_990_000), '4.990.000\u00a0₫');
    assert.equal(formatVnd(190_000), '190.000\u00a0₫');
    assert.equal(formatVnd(0), '0\u00a0₫');
  });
});

describe('formatVietnamTime', () => {
  it('shows HH:mm dd/MM/yyyy in Asia/Ho_Chi_Minh (UTC+7)', () => {
    assert.equal(formatVietnamTime('2027-01-05T17:05:00Z'), '00:05 06/01/2027');
    assert.equal(formatVietnamTime('2027-01-05T02:30:00.000Z'), '09:30 05/01/2027');
    assert.equal(formatVietnamTime(Date.UTC(2026, 11, 21, 12, 0)), '19:00 21/12/2026');
  });

  it('returns an empty string for a value that is not a date', () => {
    assert.equal(formatVietnamTime('not a date'), '');
  });
});
