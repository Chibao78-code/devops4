import { createLogger, createMetrics } from '@flashmart/telemetry';
import { SignJWT, decodeJwt, decodeProtectedHeader } from 'jose';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import type { Pool } from 'pg';
import {
  AdminAuth,
  loginRequestSchema,
  MAX_TOKEN_LENGTH,
  TOKEN_AUDIENCE,
  TOKEN_ISSUER,
  TOKEN_TTL_SECONDS,
} from '../../src/admin-auth.ts';
import type { Database } from '../../src/db/client.ts';
import { createApiMetrics } from '../../src/metrics.ts';

const SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const OTHER_SECRET = 'another-unit-test-secret-0123456789-xyz';
const adminId = randomUUID();

const auth = new AdminAuth({
  // authenticate() never reads the database (BR-A14).
  db: {} as Database,
  metrics: createApiMetrics(
    createMetrics({ version: 't', commit: 't', defaultMetrics: false }).registry,
    { totalCount: 0, idleCount: 0, waitingCount: 0 } as Pool,
  ),
  logger: createLogger({ service: 'api', env: 'local', version: 'test', level: 'silent' }),
  limits: { checkLogin: () => Promise.resolve(undefined) },
  jwtSecret: SECRET,
});

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

interface TokenOptions {
  secret?: string;
  alg?: 'HS256' | 'HS512';
  issuer?: string;
  audience?: string;
  issuedAt?: number;
  expiresAt?: number;
  claims?: Record<string, unknown>;
  jti?: string | null;
}

/** A token like the one login signs, with one thing changed at a time. */
function token(options: TokenOptions = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const issuedAt = options.issuedAt ?? now;
  const jwt = new SignJWT({ username: 'admin', ...options.claims })
    .setProtectedHeader({ alg: options.alg ?? 'HS256', typ: 'JWT' })
    .setSubject(adminId)
    .setIssuer(options.issuer ?? TOKEN_ISSUER)
    .setAudience(options.audience ?? TOKEN_AUDIENCE)
    .setIssuedAt(issuedAt)
    .setExpirationTime(options.expiresAt ?? issuedAt + TOKEN_TTL_SECONDS);
  if (options.jti !== null) jwt.setJti(options.jti ?? randomUUID());
  return jwt.sign(new TextEncoder().encode(options.secret ?? SECRET));
}

describe('admin token verification (BR-A12, AC-S1-08-04)', () => {
  it('accepts a valid token and takes the actor from its claims (BR-A14)', async () => {
    const jti = randomUUID();
    const result = await auth.authenticate(`Bearer ${await token({ jti })}`);
    assert.deepEqual(result, {
      ok: true,
      actor: { id: adminId, username: 'admin', sessionId: jti },
    });
    // The scheme is case-insensitive (RFC 6750).
    assert.equal((await auth.authenticate(`bearer ${await token()}`)).ok, true);
  });

  it('answers missing_token without a Bearer header', async () => {
    const valid = await token();
    for (const header of [undefined, '', 'Bearer', 'Bearer ', `Basic ${valid}`, valid]) {
      assert.deepEqual(await auth.authenticate(header), { ok: false, reason: 'missing_token' });
    }
  });

  it('answers expired for a well-signed token past exp, with no clock tolerance', async () => {
    const now = Math.floor(Date.now() / 1000);
    const expired = await token({ issuedAt: now - TOKEN_TTL_SECONDS - 1, expiresAt: now - 1 });
    assert.deepEqual(await auth.authenticate(`Bearer ${expired}`), {
      ok: false,
      reason: 'expired',
    });
  });

  it('answers invalid_token for a forged, altered or foreign token', async () => {
    const valid = await token();
    const [header, payload] = valid.split('.');
    const altered = `${header}.${base64url({ ...decodeJwt(valid), username: 'root' })}.${valid.split('.')[2]}`;
    const unsigned = `${base64url({ alg: 'none', typ: 'JWT' })}.${payload}.`;
    const cases: [string, string][] = [
      ['other secret', await token({ secret: OTHER_SECRET })],
      ['alg none', unsigned],
      ['payload changed after signing', altered],
      ['HS512 with the right secret', await token({ alg: 'HS512' })],
      ['other audience', await token({ audience: 'flashmart-web' })],
      ['other issuer', await token({ issuer: 'someone-else' })],
      ['no jti', await token({ jti: null })],
      ['jti not a uuid', await token({ jti: 'session-1' })],
      ['no username', await token({ claims: { username: undefined } })],
      ['not a JWT', 'abc.def.ghi'],
      ['too long', 'a'.repeat(MAX_TOKEN_LENGTH + 1)],
    ];
    for (const [name, candidate] of cases) {
      assert.deepEqual(
        await auth.authenticate(`Bearer ${candidate}`),
        { ok: false, reason: 'invalid_token' },
        name,
      );
    }
    assert.equal(decodeProtectedHeader(unsigned).alg, 'none');
  });
});

describe('login body (BR-A10)', () => {
  it('accepts a username and a password of 1 to 128 characters, nothing else', () => {
    assert.equal(loginRequestSchema.safeParse({ username: 'admin', password: 'p' }).success, true);
    const bad: unknown[] = [
      {},
      { username: 'admin' },
      { username: 'ad min', password: 'p' },
      { username: 'a'.repeat(65), password: 'p' },
      { username: 'admin', password: '' },
      { username: 'admin', password: 'x'.repeat(129) },
      { username: 'admin', password: 12345678 },
      { username: 'admin', password: 'p', role: 'root' },
      null,
    ];
    for (const body of bad) {
      assert.equal(loginRequestSchema.safeParse(body).success, false, JSON.stringify(body));
    }
  });
});
