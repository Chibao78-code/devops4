import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isStockCheckViolation,
  MAX_ITEMS,
  MAX_QUANTITY,
  orderRequestSchema,
} from '../../src/orders.ts';

const id = '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77';
const item = (quantity = 1, productId = id) => ({ product_id: productId, quantity });

describe('orderRequestSchema (S1-04)', () => {
  it('accepts a valid order and lower-cases product ids', () => {
    const parsed = orderRequestSchema.parse({
      customer_ref: 'k6-vu-12:iter.3',
      items: [item(2, id.toUpperCase())],
    });
    assert.deepEqual(parsed.items, [{ product_id: id, quantity: 2 }]);
  });

  it('rejects bad customer refs, quantities, ids and duplicate products', () => {
    const bad = [
      { customer_ref: '', items: [item()] },
      { customer_ref: 'user@example.com', items: [item()] },
      { customer_ref: 'x'.repeat(65), items: [item()] },
      { customer_ref: 'x', items: [] },
      { customer_ref: 'x', items: [item(0)] },
      { customer_ref: 'x', items: [item(MAX_QUANTITY + 1)] },
      { customer_ref: 'x', items: [item(1.5)] },
      { customer_ref: 'x', items: [item(1, 'nope')] },
      { customer_ref: 'x', items: [item(), item()] },
      {
        customer_ref: 'x',
        items: Array.from({ length: MAX_ITEMS + 1 }, (_, i) =>
          item(1, `6f1c2a9e-3b7d-4c1e-9a55-${String(i).padStart(12, '0')}`),
        ),
      },
    ];
    for (const body of bad) {
      assert.equal(orderRequestSchema.safeParse(body).success, false, JSON.stringify(body));
    }
  });
});

describe('isStockCheckViolation (GD-3 action item)', () => {
  const violation = { code: '23514', constraint: 'inventory_available_non_negative' };

  it('recognises the stock CHECK constraint, raw or wrapped by Drizzle', () => {
    assert.equal(isStockCheckViolation(violation), true);
    assert.equal(isStockCheckViolation({ message: 'Failed query', cause: violation }), true);
  });

  it('lets every other error through', () => {
    assert.equal(isStockCheckViolation({ code: '23514', constraint: 'another_check' }), false);
    assert.equal(
      isStockCheckViolation({ code: '23505', constraint: 'inventory_available_non_negative' }),
      false,
    );
    assert.equal(isStockCheckViolation(new Error('connection lost')), false);
    assert.equal(isStockCheckViolation(undefined), false);
  });
});
