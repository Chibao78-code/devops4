// Helpers for the admin and rate limit integration tests (S1-08, S1-14).
import { Queue, type Job } from 'bullmq';
import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import type { LoginResponse } from '../../src/admin-auth.ts';
import { ADMIN_USERNAME } from '../../src/db/seed.ts';
import { hashPassword } from '../../src/passwords.ts';
import type { TestApi } from './api.ts';

/** Password of the test admin: 12 characters or more, like a real one (A-02). */
export const TEST_ADMIN_PASSWORD = 'integration-admin-password-1';

/** Creates or updates the admin user with the hash of `password`, as the seed does (BR-A03). */
export async function seedAdmin(pool: Pool, password = TEST_ADMIN_PASSWORD): Promise<string> {
  const hash = await hashPassword(password);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO admin_users (username, password_hash) VALUES ($1, $2)
     ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash
     RETURNING id`,
    [ADMIN_USERNAME, hash],
  );
  assert.ok(rows[0]);
  return rows[0].id;
}

export interface LoginResult {
  res: Response;
  body: Record<string, unknown>;
}

export async function login(
  api: TestApi,
  credentials: unknown = { username: ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD },
  headers: Record<string, string> = {},
): Promise<LoginResult> {
  const res = await fetch(`${api.url}/api/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof credentials === 'string' ? credentials : JSON.stringify(credentials),
  });
  return { res, body: (await res.json()) as Record<string, unknown> };
}

/** Logs in as admin and returns the token; fails the test unless the login answers 200. */
export async function adminToken(api: TestApi, password = TEST_ADMIN_PASSWORD): Promise<string> {
  const { res, body } = await login(api, { username: ADMIN_USERNAME, password });
  assert.equal(res.status, 200, JSON.stringify(body));
  return (body as unknown as LoginResponse).token;
}

/** A JSON request to an admin route, with `Authorization: Bearer <token>` when there is a token. */
export function adminRequest(
  api: TestApi,
  method: string,
  path: string,
  options: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Response> {
  return fetch(`${api.url}${path}`, {
    method,
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
      ...options.headers,
    },
    body:
      options.body === undefined
        ? undefined
        : typeof options.body === 'string'
          ? options.body
          : JSON.stringify(options.body),
  });
}

export interface ProductRow {
  id: string;
  sku: string;
  price_vnd: number;
  initial: number;
  available: number;
  updated_at: Date;
}

export async function productRow(pool: Pool, sku: string): Promise<ProductRow> {
  const { rows } = await pool.query<ProductRow>(
    `SELECT p.id, p.sku, p.price_vnd, i.initial, i.available, p.updated_at
       FROM products AS p JOIN inventory AS i ON i.product_id = p.id
      WHERE p.sku = $1`,
    [sku],
  );
  const row = rows[0];
  assert.ok(row, sku);
  return row;
}

/** The cdn-invalidation jobs waiting or delayed in Redis database 15. */
export async function cdnJobs(api: TestApi): Promise<Job[]> {
  const queue = new Queue('cdn-invalidation', { connection: api.redis });
  try {
    return await queue.getJobs(['waiting', 'delayed', 'active', 'completed', 'failed']);
  } finally {
    await queue.close();
  }
}

/** A port nothing listens on, to point the api's Redis at when a test needs Redis down. */
export async function closedRedisUrl(): Promise<string> {
  const { createServer } = await import('node:net');
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  assert.ok(address !== null && typeof address === 'object');
  return `redis://127.0.0.1:${address.port}/15`;
}

/** Pauses the test, e.g. until a rate limit window has ended. */
export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
