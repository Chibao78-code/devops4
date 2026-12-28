import { createLogger } from '@flashmart/telemetry';
import express from 'express';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import {
  CACHE_CONTROL,
  cacheControl,
  errorHandler,
  HttpError,
  isPoolTimeout,
  notFound,
  POOL_TIMEOUT_MESSAGE,
} from '../../src/http.ts';

const logger = createLogger({ service: 'api', env: 'local', version: 'test', level: 'silent' });
const app = express();
app.get('/public', cacheControl(CACHE_CONTROL.productDetail), () => {
  throw new HttpError(409, 'conflict', { detail: 'x' });
});
app.post('/private', cacheControl(CACHE_CONTROL.private), express.json(), () => {
  throw new Error('boom');
});
app.get('/busy', cacheControl(CACHE_CONTROL.private), () => {
  // How Drizzle can surface it: the pg-pool error as the cause of a query error.
  throw new Error('Failed query: begin', { cause: new Error(POOL_TIMEOUT_MESSAGE) });
});
app.use(notFound);
app.use(errorHandler(logger));
const server = createServer(app);
let base = '';

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe('errorHandler', () => {
  it('turns HttpError into its status and replaces a public policy with no-store', async () => {
    const res = await fetch(`${base}/public`);
    assert.equal(res.status, 409);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), { error: 'conflict', detail: 'x' });
  });

  it('keeps private, no-store on private routes', async () => {
    const res = await fetch(`${base}/private`, { method: 'POST' });
    assert.equal(res.status, 500);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await res.json(), { error: 'internal_error' });
  });

  it('answers 400 invalid_json for a malformed body', async () => {
    const res = await fetch(`${base}/private`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{',
    });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'invalid_json' });
  });

  it('answers 404 not_found with no-store', async () => {
    const res = await fetch(`${base}/nothing`);
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });

  it('answers 503 database_busy with Retry-After when the pool stays full (D80, AUD-tl-02)', async () => {
    const res = await fetch(`${base}/busy`);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('retry-after'), '1');
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await res.json(), { error: 'database_busy' });
  });
});

describe('isPoolTimeout', () => {
  it('matches the pg-pool acquire timeout, also as a cause, and nothing else', () => {
    assert.equal(isPoolTimeout(new Error(POOL_TIMEOUT_MESSAGE)), true);
    assert.equal(isPoolTimeout(new Error('x', { cause: new Error(POOL_TIMEOUT_MESSAGE) })), true);
    assert.equal(isPoolTimeout(new Error('connect ECONNREFUSED 127.0.0.1:5432')), false);
    assert.equal(isPoolTimeout(POOL_TIMEOUT_MESSAGE), false);
    assert.equal(isPoolTimeout(undefined), false);
  });
});
