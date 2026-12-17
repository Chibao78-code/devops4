import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { currentRequestId, requestIdFrom, runWithRequestContext } from '../src/context.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('requestIdFrom', () => {
  it('keeps ids from Caddy and other safe values', () => {
    assert.equal(
      requestIdFrom('6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77'),
      '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77',
    );
    assert.equal(requestIdFrom(['k6-vu1:iter.2', 'second']), 'k6-vu1:iter.2');
  });

  it('replaces missing, oversized or unsafe values with a new UUID', () => {
    for (const header of [undefined, '', 'a'.repeat(129), 'x\ny', '<script>', 'a b']) {
      assert.match(requestIdFrom(header), UUID, String(header));
    }
  });
});

describe('request context', () => {
  it('follows async calls and stays isolated between requests', async () => {
    const seen = await Promise.all(
      ['a', 'b', 'c'].map((requestId) =>
        runWithRequestContext({ requestId }, async () => {
          await new Promise((resolve) => setTimeout(resolve, Math.random() * 10));
          await Promise.resolve();
          return currentRequestId();
        }),
      ),
    );
    assert.deepEqual(seen, ['a', 'b', 'c']);
    assert.equal(currentRequestId(), undefined);
  });
});
