// customer_ref of this browser (docs/specs/S1-09-web.md BR-W20 to BR-W22): "web-" + a random UUID,
// created at the first order and kept in localStorage. It is not personal data and is only sent in
// the body of POST /api/orders: never in a cookie, a URL or a log line.

export const CUSTOMER_REF_KEY = 'flashmart.customer_ref';

const STORED_REF = /^web-[0-9a-f-]{36}$/;

/** The part of the Web Storage API this module needs, so tests can pass a fake. */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Returns a function that gives the customer_ref of this browser. A stored value that does not look
 * like one of ours is replaced. When storage is missing or throws (private mode, blocked storage)
 * the ref lives in memory for the life of the page.
 */
export function customerRefSource(
  storage: () => KeyValueStorage | undefined,
  newId: () => string,
): () => string {
  let inMemory: string | undefined;
  return () => {
    try {
      const stored = storage()?.getItem(CUSTOMER_REF_KEY);
      if (stored !== null && stored !== undefined && STORED_REF.test(stored)) return stored;
    } catch {
      // Storage not readable: fall back to memory below.
    }
    inMemory ??= `web-${newId()}`;
    try {
      storage()?.setItem(CUSTOMER_REF_KEY, inMemory);
    } catch {
      // Storage not writable: keep the value in memory only.
    }
    return inMemory;
  };
}
