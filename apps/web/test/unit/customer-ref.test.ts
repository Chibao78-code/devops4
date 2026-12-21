import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CUSTOMER_REF_KEY,
  customerRefSource,
  type KeyValueStorage,
} from '../../src/lib/customer-ref.ts';

const API_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/; // orderRequestSchema of apps/api/src/orders.ts

function memoryStorage(initial: Record<string, string> = {}): KeyValueStorage & {
  data: Map<string, string>;
} {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
  };
}

let counter = 0;
const newId = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;

describe('customerRefSource (BR-W20)', () => {
  it('creates web-<uuid> once and keeps it in storage', () => {
    const storage = memoryStorage();
    const ref = customerRefSource(() => storage, newId);
    const first = ref();
    assert.match(first, /^web-[0-9a-f-]{36}$/);
    assert.equal(first.length, 40);
    assert.match(first, API_PATTERN);
    assert.equal(storage.data.get(CUSTOMER_REF_KEY), first);
    assert.equal(ref(), first);
    // Another page of the same browser reads the stored value.
    assert.equal(customerRefSource(() => storage, newId)(), first);
  });

  it('replaces a stored value that is not one of ours', () => {
    const storage = memoryStorage({ [CUSTOMER_REF_KEY]: 'user@example.com' });
    const ref = customerRefSource(() => storage, newId)();
    assert.match(ref, /^web-/);
    assert.equal(storage.data.get(CUSTOMER_REF_KEY), ref);
  });

  it('keeps the ref in memory when storage throws or is missing', () => {
    const broken: KeyValueStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    const ref = customerRefSource(() => broken, newId);
    const first = ref();
    assert.match(first, /^web-/);
    assert.equal(ref(), first);
    const none = customerRefSource(() => undefined, newId);
    assert.equal(none(), none());
  });
});
