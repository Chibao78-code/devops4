import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  bearerToken,
  MAX_REVALIDATE_BODY_BYTES,
  parseRevalidateBody,
  productTag,
  tokenMatches,
} from '../../src/lib/revalidate.ts';

const tag = (n: number) => productTag(`b7e0c3d2-1a4f-4e8b-9c21-${String(n).padStart(12, '0')}`);

describe('bearerToken and tokenMatches (BR-W73 step 1)', () => {
  it('reads the token of a Bearer header', () => {
    assert.equal(bearerToken('Bearer abc.def'), 'abc.def');
    assert.equal(bearerToken('bearer abc'), 'abc');
    assert.equal(bearerToken('Basic abc'), undefined);
    assert.equal(bearerToken('Bearer '), undefined);
    assert.equal(bearerToken(undefined), undefined);
    assert.equal(bearerToken(null), undefined);
  });

  it('compares tokens of any length without throwing', () => {
    const expected = 'a-revalidate-token-of-32-chars-x';
    assert.equal(tokenMatches(expected, expected), true);
    assert.equal(tokenMatches(`${expected}x`, expected), false);
    assert.equal(tokenMatches('short', expected), false);
    assert.equal(tokenMatches(undefined, expected), false);
  });
});

describe('parseRevalidateBody (BR-W73 step 2)', () => {
  it('accepts 1 to 10 distinct product tags in order', () => {
    assert.deepEqual(parseRevalidateBody(JSON.stringify({ tags: [tag(2), tag(1)] })), {
      ok: true,
      tags: [tag(2), tag(1)],
    });
    const ten = Array.from({ length: 10 }, (_, i) => tag(i));
    assert.equal(parseRevalidateBody(JSON.stringify({ tags: ten })).ok, true);
  });

  it('refuses every body of AC-S1-09-14 with problems that never echo values', () => {
    const bodies = [
      '{}',
      '{"tags":[]}',
      JSON.stringify({ tags: Array.from({ length: 11 }, (_, i) => tag(i)) }),
      '{"tags":["product:abc"]}',
      JSON.stringify({ tags: [tag(1).toUpperCase()] }),
      JSON.stringify({ tags: [tag(1), tag(1)] }),
      JSON.stringify({ tags: [tag(1)], extra: 'secret-value' }),
      JSON.stringify({ tags: [tag(1)], pad: 'x'.repeat(MAX_REVALIDATE_BODY_BYTES) }),
      '{"tags":',
      '[]',
      '"tags"',
      JSON.stringify({ tags: 'product:x' }),
      JSON.stringify({ tags: [42] }),
    ];
    for (const raw of bodies) {
      const result = parseRevalidateBody(raw);
      assert.equal(result.ok, false, raw.slice(0, 60));
      if (!result.ok) {
        assert.ok(result.problems.length > 0);
        assert.ok(!result.problems.join(' ').includes('secret-value'));
      }
    }
  });
});
