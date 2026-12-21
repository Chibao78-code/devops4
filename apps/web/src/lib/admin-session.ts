// The admin session without cookies (docs/specs/S1-09-web.md BR-W61 to BR-W63): the JWT and its
// expiry live in sessionStorage of one tab only, and are sent as a Bearer header. Never put the token
// in a URL, localStorage, a cookie or a log line.
import { isObject } from './api-types.ts';
import type { KeyValueStorage } from './customer-ref.ts';

export const ADMIN_SESSION_KEY = 'flashmart.admin.session';

/** The browser checks the expiry before each call and on this interval (BR-W63). */
export const SESSION_CHECK_INTERVAL_MS = 30_000;

export interface AdminSession {
  token: string;
  expires_at: string;
}

export interface SessionStorageLike extends KeyValueStorage {
  removeItem(key: string): void;
}

/** The stored session, or undefined when there is none, it is malformed or it has expired. */
export function readSession(
  storage: SessionStorageLike | undefined,
  now: number,
): AdminSession | undefined {
  let raw: string | null | undefined;
  try {
    raw = storage?.getItem(ADMIN_SESSION_KEY);
  } catch {
    return undefined;
  }
  if (raw === null || raw === undefined) return undefined;
  const session = parseSession(raw);
  return session !== undefined && !isExpired(session, now) ? session : undefined;
}

/** True when a session is stored, whether or not it is still valid. */
export function hasStoredSession(storage: SessionStorageLike | undefined): boolean {
  try {
    return storage?.getItem(ADMIN_SESSION_KEY) != null;
  } catch {
    return false;
  }
}

function parseSession(raw: string): AdminSession | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    if (
      isObject(value) &&
      typeof value['token'] === 'string' &&
      value['token'] !== '' &&
      typeof value['expires_at'] === 'string'
    ) {
      return { token: value['token'], expires_at: value['expires_at'] };
    }
  } catch {
    // Not JSON: treated as no session.
  }
  return undefined;
}

export function isExpired(session: AdminSession, now: number): boolean {
  const expiresAt = Date.parse(session.expires_at);
  return Number.isNaN(expiresAt) || now >= expiresAt;
}

/** The session from a 200 login body `{token, token_type, expires_at}`. */
export function sessionFromLogin(body: unknown): AdminSession | undefined {
  if (
    isObject(body) &&
    typeof body['token'] === 'string' &&
    body['token'] !== '' &&
    typeof body['expires_at'] === 'string' &&
    !Number.isNaN(Date.parse(body['expires_at']))
  ) {
    return { token: body['token'], expires_at: body['expires_at'] };
  }
  return undefined;
}

export function saveSession(storage: SessionStorageLike | undefined, session: AdminSession): void {
  try {
    storage?.setItem(ADMIN_SESSION_KEY, JSON.stringify(session));
  } catch {
    // Storage full or blocked: the session lasts until the page is left.
  }
}

export function clearSession(storage: SessionStorageLike | undefined): void {
  try {
    storage?.removeItem(ADMIN_SESSION_KEY);
  } catch {
    // Nothing more to do.
  }
}
