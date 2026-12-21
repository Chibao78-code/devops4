// Admin login and admin tokens (docs/specs/S1-08-admin-rate-limit-audit.md sections 2.2 to 2.4;
// TL decision D16).
// Login (BR-A10): rate limit per client IP before the body is read (BR-A24), body check (400),
// password check in constant time with the same scrypt work for an unknown username (BR-A05), then a
// JWT signed HS256 with JWT_SECRET that lives 15 minutes (BR-A11).
// Every other admin route verifies that JWT (BR-A12) and takes the actor from its claims, without
// reading admin_users again (BR-A14). No refresh token, no server-side logout (BR-A13).
// Nothing secret reaches a log line: no password, hash, token or Authorization header (BR-A15).
import type { Logger } from '@flashmart/telemetry';
import { eq } from 'drizzle-orm';
import { errors, jwtVerify, SignJWT } from 'jose';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Database } from './db/client.ts';
import { adminUsers } from './db/schema.ts';
import { HttpError, invalidRequest, problemsOf } from './http.ts';
import type { ApiMetrics } from './metrics.ts';
import { checkDecoyPassword, MAX_PASSWORD_LENGTH, verifyPassword } from './passwords.ts';
import { rateLimitedError, type RateLimits } from './rate-limit.ts';

export const TOKEN_ISSUER = 'flashmart-api';
export const TOKEN_AUDIENCE = 'flashmart-admin';
export const TOKEN_TTL_SECONDS = 15 * 60;
export const MAX_TOKEN_LENGTH = 4_096;

export const loginRequestSchema = z.strictObject({
  username: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
});

export interface LoginResponse {
  token: string;
  token_type: 'Bearer';
  expires_at: string;
}

/** Who made an admin change (BR-A14). `sessionId` is the token's jti: one per login. */
export interface AdminActor {
  id: string;
  username: string;
  sessionId: string;
}

/** The actor fields every admin.* event carries (BR-A61). */
export function actorFields(actor: AdminActor) {
  return {
    actor_id: actor.id,
    actor_username: actor.username,
    actor_session_id: actor.sessionId,
  };
}

/** `reason` of admin.auth.rejected (spec section 5). */
export type AuthFailure = 'missing_token' | 'invalid_token' | 'expired';
export type Authentication = { ok: true; actor: AdminActor } | { ok: false; reason: AuthFailure };

/** RFC 6750: the scheme is case-insensitive. */
const BEARER = /^Bearer +(\S+)$/i;

const tokenClaims = z.object({
  sub: z.guid(),
  username: z.string().min(1).max(64),
  jti: z.guid(),
});

export interface AdminAuthDeps {
  db: Database;
  metrics: ApiMetrics;
  logger: Logger;
  limits: Pick<RateLimits, 'checkLogin'>;
  /** At least 32 characters (config.ts). */
  jwtSecret: string;
}

export class AdminAuth {
  readonly #deps: AdminAuthDeps;
  readonly #key: Uint8Array;

  constructor(deps: AdminAuthDeps) {
    this.#deps = deps;
    this.#key = new TextEncoder().encode(deps.jwtSecret);
  }

  /** Step 1 of BR-A10: counts the attempt of `clientIp` and throws the 429 when over the limit. */
  async admitLogin(clientIp: string): Promise<void> {
    const { limits, metrics, logger } = this.#deps;
    const limited = await limits.checkLogin(clientIp);
    if (limited === undefined) return;
    metrics.adminLoginAttempts.inc({ result: 'rate_limited' });
    logger.warn(
      { event: 'admin.login.rate_limited', retry_after_s: limited.retryAfterSeconds },
      'admin.login.rate_limited',
    );
    throw rateLimitedError(limited);
  }

  /** Counts a login whose body could not even be read (invalid JSON, over 4 KiB). */
  countUnreadableLogin(): void {
    this.#deps.metrics.adminLoginAttempts.inc({ result: 'invalid' });
  }

  /** Steps 2 to 4 of BR-A10 for the parsed JSON body. */
  async login(body: unknown): Promise<LoginResponse> {
    const { db, metrics, logger } = this.#deps;
    const parsed = loginRequestSchema.safeParse(body);
    if (!parsed.success) {
      metrics.adminLoginAttempts.inc({ result: 'invalid' });
      throw invalidRequest(problemsOf(parsed.error.issues));
    }
    const { username, password } = parsed.data;
    const [user] = await metrics.timeQuery('admin_get_user', () =>
      db.select().from(adminUsers).where(eq(adminUsers.username, username)),
    );
    if (user === undefined) {
      await checkDecoyPassword(password);
      throw this.#refuse('unknown_user');
    }
    const check = await verifyPassword(password, user.passwordHash);
    if (check === 'malformed') {
      // An operator problem (a hand-edited hash), not a guess: error level, same answer as a guess.
      metrics.adminLoginAttempts.inc({ result: 'failure' });
      logger.error(
        { event: 'admin.login.misconfigured', actor_username: user.username },
        'admin.login.misconfigured',
      );
      throw new HttpError(401, 'invalid_credentials');
    }
    if (check === 'mismatch') throw this.#refuse('wrong_password');

    const issuedAt = Math.floor(Date.now() / 1000);
    const expiresAt = issuedAt + TOKEN_TTL_SECONDS;
    const sessionId = randomUUID();
    const token = await new SignJWT({ username: user.username })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(user.id)
      .setJti(sessionId)
      .setIssuer(TOKEN_ISSUER)
      .setAudience(TOKEN_AUDIENCE)
      .setIssuedAt(issuedAt)
      .setExpirationTime(expiresAt)
      .sign(this.#key);
    const expires = new Date(expiresAt * 1000).toISOString();
    metrics.adminLoginAttempts.inc({ result: 'success' });
    logger.info(
      {
        event: 'admin.login.succeeded',
        ...actorFields({ id: user.id, username: user.username, sessionId }),
        expires_at: expires,
      },
      'admin.login.succeeded',
    );
    return { token, token_type: 'Bearer', expires_at: expires };
  }

  /** The same 401 body for both reasons; only the log says which one, never the typed username. */
  #refuse(reason: 'unknown_user' | 'wrong_password'): HttpError {
    this.#deps.metrics.adminLoginAttempts.inc({ result: 'failure' });
    this.#deps.logger.warn({ event: 'admin.login.failed', reason }, 'admin.login.failed');
    return new HttpError(401, 'invalid_credentials');
  }

  /**
   * BR-A12: the actor of `Authorization: Bearer <jwt>` when the token is an HS256 JWT signed with
   * JWT_SECRET, issued by flashmart-api for flashmart-admin, and not expired (no clock tolerance).
   */
  async authenticate(authorization: string | undefined): Promise<Authentication> {
    const token = authorization === undefined ? undefined : BEARER.exec(authorization)?.[1];
    if (token === undefined) return { ok: false, reason: 'missing_token' };
    if (token.length > MAX_TOKEN_LENGTH) return { ok: false, reason: 'invalid_token' };
    try {
      const { payload } = await jwtVerify(token, this.#key, {
        // Only HS256: a token that says alg "none", or any other algorithm, is refused.
        algorithms: ['HS256'],
        issuer: TOKEN_ISSUER,
        audience: TOKEN_AUDIENCE,
        clockTolerance: 0,
        requiredClaims: ['sub', 'jti', 'iat', 'exp'],
      });
      const claims = tokenClaims.safeParse(payload);
      if (!claims.success) return { ok: false, reason: 'invalid_token' };
      return {
        ok: true,
        actor: { id: claims.data.sub, username: claims.data.username, sessionId: claims.data.jti },
      };
    } catch (err) {
      return { ok: false, reason: err instanceof errors.JWTExpired ? 'expired' : 'invalid_token' };
    }
  }
}
