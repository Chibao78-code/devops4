import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ADMIN_SESSION_KEY,
  clearSession,
  hasStoredSession,
  readSession,
  saveSession,
  sessionFromLogin,
  type SessionStorageLike,
} from '../../src/lib/admin-session.ts';

function memoryStorage(): SessionStorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

const NOW = Date.parse('2027-01-05T05:00:00Z');

describe('admin session in sessionStorage (BR-W61 to BR-W63)', () => {
  it('stores {token, expires_at} from the login answer under its key', () => {
    const storage = memoryStorage();
    const session = sessionFromLogin({
      token: 'jwt.value',
      token_type: 'Bearer',
      expires_at: '2027-01-05T05:15:00Z',
    });
    assert.deepEqual(session, { token: 'jwt.value', expires_at: '2027-01-05T05:15:00Z' });
    saveSession(storage, session);
    assert.deepEqual(JSON.parse(storage.data.get(ADMIN_SESSION_KEY) ?? ''), session);
    assert.deepEqual(readSession(storage, NOW), session);
  });

  it('treats an expired or malformed session as no session', () => {
    const storage = memoryStorage();
    saveSession(storage, { token: 'jwt', expires_at: '2027-01-05T04:59:59Z' });
    assert.equal(readSession(storage, NOW), undefined);
    assert.equal(hasStoredSession(storage), true, 'so the page can say it expired');
    storage.data.set(ADMIN_SESSION_KEY, '{not json');
    assert.equal(readSession(storage, NOW), undefined);
    storage.data.set(ADMIN_SESSION_KEY, JSON.stringify({ token: '', expires_at: 'x' }));
    assert.equal(readSession(storage, NOW), undefined);
  });

  it('forgets the token on logout', () => {
    const storage = memoryStorage();
    saveSession(storage, { token: 'jwt', expires_at: '2027-01-05T05:15:00Z' });
    clearSession(storage);
    assert.equal(storage.data.has(ADMIN_SESSION_KEY), false);
    assert.equal(hasStoredSession(storage), false);
  });

  it('refuses a login answer without a usable token or expiry', () => {
    assert.equal(sessionFromLogin({ token: 'x' }), undefined);
    assert.equal(sessionFromLogin({ token: '', expires_at: '2027-01-05T05:15:00Z' }), undefined);
    assert.equal(sessionFromLogin({ token: 'x', expires_at: 'later' }), undefined);
    assert.equal(sessionFromLogin(null), undefined);
  });
});
