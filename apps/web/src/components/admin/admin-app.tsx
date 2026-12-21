'use client';

// The admin page (docs/specs/S1-09-web.md BR-W60 to BR-W63): login form, or the dashboard while the
// session in sessionStorage is valid. Every admin call checks the expiry first; a 401 from the api
// ends the session too.
import { use, useCallback, useEffect, useState, type FormEvent } from 'react';
import { browser } from 'react-dom';
import {
  ADMIN_MESSAGES,
  isUnauthorized,
  loginFailureNotice,
  type AdminNotice,
} from '../../lib/admin.ts';
import {
  clearSession,
  hasStoredSession,
  isExpired,
  readSession,
  saveSession,
  SESSION_CHECK_INTERVAL_MS,
  sessionFromLogin,
  type AdminSession,
} from '../../lib/admin-session.ts';
import { callApi, type ApiCall, type ApiResult } from '../../lib/api-client.ts';
import { AdminDashboard } from './admin-dashboard.tsx';
import { AdminNoticeView } from './admin-notice.tsx';

/** An admin api call with the session token, or undefined when the session ended instead. */
export type AdminCall = (call: Omit<ApiCall, 'token'>) => Promise<ApiResult | undefined>;

const EXPIRED: AdminNotice = { tone: 'error', text: ADMIN_MESSAGES.sessionExpired };

export function AdminApp() {
  use(browser('The admin session lives in sessionStorage of this tab.'));
  const [session, setSession] = useState<AdminSession | undefined>(() =>
    readSession(sessionStorage, Date.now()),
  );
  const [notice, setNotice] = useState<AdminNotice | undefined>(() =>
    hasStoredSession(sessionStorage) && readSession(sessionStorage, Date.now()) === undefined
      ? EXPIRED
      : undefined,
  );

  const expire = useCallback(() => {
    clearSession(sessionStorage);
    setSession(undefined);
    setNotice(EXPIRED);
  }, []);

  useEffect(() => {
    if (session === undefined) return;
    const timer = setInterval(() => {
      if (isExpired(session, Date.now())) expire();
    }, SESSION_CHECK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [session, expire]);

  const adminCall = useCallback<AdminCall>(
    async (call) => {
      // Read again: another script on the page could not have changed it, but the clock has.
      const current = readSession(sessionStorage, Date.now());
      if (current === undefined) {
        expire();
        return undefined;
      }
      const result = await callApi({ ...call, token: current.token });
      if (isUnauthorized(result)) {
        expire();
        return undefined;
      }
      return result;
    },
    [expire],
  );

  if (session === undefined) {
    return (
      <LoginForm
        notice={notice}
        onLoggedIn={(next) => {
          saveSession(sessionStorage, next);
          setNotice(undefined);
          setSession(next);
        }}
      />
    );
  }
  return (
    <AdminDashboard
      adminCall={adminCall}
      onLogout={() => {
        // Logging out only forgets the token in this tab (BR-A13).
        clearSession(sessionStorage);
        setNotice(undefined);
        setSession(undefined);
      }}
    />
  );
}

function LoginForm({
  notice,
  onLoggedIn,
}: {
  notice: AdminNotice | undefined;
  onLoggedIn: (session: AdminSession) => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<AdminNotice | undefined>(notice);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body = { username, password };
    // The password field is emptied after every attempt (BR-W61).
    setPassword('');
    setPending(true);
    const result = await callApi({ method: 'POST', path: '/api/admin/login', body });
    setPending(false);
    const session =
      result.kind === 'response' && result.status === 200
        ? sessionFromLogin(result.body)
        : undefined;
    if (session !== undefined) {
      onLoggedIn(session);
      return;
    }
    setMessage(loginFailureNotice(result));
  };

  // method="post": even if the form were ever submitted without JavaScript, the password would not
  // end up in the URL.
  return (
    <form
      data-testid="admin-login-form"
      method="post"
      className="admin-section"
      onSubmit={(event) => void submit(event)}
    >
      <h2>Đăng nhập</h2>
      <div className="form-row">
        <label>
          Tên đăng nhập{' '}
          <input
            data-testid="admin-username"
            name="username"
            autoComplete="username"
            required
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </label>
        <label>
          Mật khẩu{' '}
          <input
            data-testid="admin-password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        <button data-testid="admin-login-button" type="submit" disabled={pending}>
          Đăng nhập
        </button>
      </div>
      <AdminNoticeView notice={message} />
    </form>
  );
}
