// Admin login, tokens, price, stock and flash sale changes, cache invalidation and audit events
// against PostgreSQL and Redis database 15 (docs/specs/S1-08-admin-rate-limit-audit.md section 7).
import { decodeJwt, decodeProtectedHeader, SignJWT } from 'jose';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AdminProductUpdate, AdminProductView } from '../../src/admin-products.ts';
import { productCacheKey, type ProductView } from '../../src/catalog.ts';
import { createPool } from '../../src/db/client.ts';
import { ADMIN_USERNAME, FLASH_SALE_SKU } from '../../src/db/seed.ts';
import type { PlacedOrder } from '../../src/orders.ts';
import {
  adminRequest,
  adminToken,
  cdnJobs,
  login,
  productRow,
  seedAdmin,
  sleep,
  TEST_ADMIN_PASSWORD,
} from './admin-helpers.ts';
import {
  clearTestRedis,
  memoryLogger,
  prepareDatabase,
  seriesValue,
  silentLogger,
  startApi,
  type MemoryLogger,
  type TestApi,
} from './api.ts';
import { startFakePayments, type FakePayments } from './fake-payments.ts';
import { FIXTURE_JWT_SECRET, testDatabaseConfig } from './harness.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PRIVATE = 'private, no-store';

let api: TestApi;
let log: MemoryLogger;
let gateway: FakePayments;
let adminId: string;
let token: string;

before(async () => {
  await prepareDatabase();
  gateway = await startFakePayments();
  log = memoryLogger();
  // A high login limit here: the login limit itself is tested with its own api below.
  api = await startApi({
    paymentBaseUrl: gateway.url,
    logger: log.logger,
    rateLimits: { loginPerIp: 1_000 },
  });
  await clearTestRedis(api.redis);
  adminId = await seedAdmin(api.pool);
  token = await adminToken(api);
});
after(async () => {
  await api.close();
  await gateway.close();
});

const attempts = (result: string) =>
  seriesValue(api.metrics, 'flashmart_admin_login_attempts_total', { result });

/** Log lines written since `from` (an index into log.lines()). */
const linesSince = (from: number) => log.lines().slice(from);
const eventsSince = (from: number, event: string) =>
  linesSince(from).filter((line) => line['event'] === event);

describe('POST /api/admin/login (BR-A10, BR-A11; AC-S1-08-01, AC-S1-08-02)', () => {
  it('answers 200 with a 15-minute HS256 JWT for the right password', async () => {
    const successes = (await attempts('success')) ?? 0;
    const from = log.lines().length;
    const { res, body } = await login(api);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), PRIVATE);
    assert.equal(res.headers.get('set-cookie'), null);
    assert.deepEqual(Object.keys(body).sort(), ['expires_at', 'token', 'token_type']);
    assert.equal(body['token_type'], 'Bearer');
    const jwt = String(body['token']);
    assert.equal(decodeProtectedHeader(jwt).alg, 'HS256');
    const claims = decodeJwt(jwt);
    assert.equal(claims.iss, 'flashmart-api');
    assert.equal(claims.aud, 'flashmart-admin');
    assert.equal(claims.sub, adminId);
    assert.equal(claims['username'], ADMIN_USERNAME);
    assert.equal((claims.exp ?? 0) - (claims.iat ?? 0), 900);
    assert.match(String(claims.jti), UUID);
    assert.equal(body['expires_at'], new Date((claims.exp ?? 0) * 1000).toISOString());
    assert.ok(Math.abs((claims.iat ?? 0) * 1000 - Date.now()) < 5_000);
    assert.equal(await attempts('success'), successes + 1);

    const [succeeded] = eventsSince(from, 'admin.login.succeeded');
    assert.equal(succeeded?.['level'], 'info');
    assert.equal(succeeded?.['actor_id'], adminId);
    assert.equal(succeeded?.['actor_username'], ADMIN_USERNAME);
    assert.equal(succeeded?.['actor_session_id'], claims.jti);
    assert.equal(succeeded?.['expires_at'], body['expires_at']);
    const written = JSON.stringify(linesSince(from));
    assert.ok(!written.includes(jwt), 'no token in the log');
    assert.ok(!written.includes(TEST_ADMIN_PASSWORD), 'no password in the log');
  });

  it('answers the same 401 for a wrong password and an unknown username', async () => {
    const failures = (await attempts('failure')) ?? 0;
    const from = log.lines().length;
    const wrong = await login(api, { username: ADMIN_USERNAME, password: 'not-the-password-1' });
    const nobody = await login(api, { username: 'nobody', password: TEST_ADMIN_PASSWORD });
    for (const { res, body } of [wrong, nobody]) {
      assert.equal(res.status, 401);
      assert.equal(res.headers.get('cache-control'), PRIVATE);
      assert.deepEqual(body, {
        error: 'invalid_credentials',
        request_id: res.headers.get('x-request-id'),
      });
    }
    assert.equal(await attempts('failure'), failures + 2);
    const failed = eventsSince(from, 'admin.login.failed');
    assert.deepEqual(
      failed.map((line) => [line['level'], line['reason']]),
      [
        ['warn', 'wrong_password'],
        ['warn', 'unknown_user'],
      ],
    );
    const written = JSON.stringify(linesSince(from));
    assert.ok(!written.includes('not-the-password-1'));
    assert.ok(!written.includes(TEST_ADMIN_PASSWORD));
    assert.ok(!written.includes('nobody'), 'the typed username is not logged');
  });

  it('counts each malformed body once as invalid: 400 invalid_request, invalid_json, 413', async () => {
    const invalid = (await attempts('invalid')) ?? 0;
    const cases: [unknown, number, string][] = [
      [{ username: ADMIN_USERNAME }, 400, 'invalid_request'],
      [{ username: 'ad min', password: 'x' }, 400, 'invalid_request'],
      [
        { username: ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD, role: 'root' },
        400,
        'invalid_request',
      ],
      ['{"username":', 400, 'invalid_json'],
      [
        JSON.stringify({ username: ADMIN_USERNAME, password: 'x'.repeat(5_000) }),
        413,
        'payload_too_large',
      ],
    ];
    for (const [credentials, status, error] of cases) {
      const { res, body } = await login(api, credentials);
      assert.equal(res.status, status, JSON.stringify(credentials).slice(0, 80));
      assert.equal(body['error'], error);
      assert.equal(res.headers.get('cache-control'), PRIVATE);
      if (error === 'invalid_request') assert.ok(Array.isArray(body['problems']));
    }
    assert.equal(await attempts('invalid'), invalid + cases.length);
  });

  it('refuses a malformed stored hash like a wrong password and logs admin.login.misconfigured', async () => {
    const from = log.lines().length;
    await api.pool.query('UPDATE admin_users SET password_hash = $1 WHERE username = $2', [
      'scrypt$1000$8$3$AAAA$BBBB',
      ADMIN_USERNAME,
    ]);
    try {
      const { res, body } = await login(api);
      assert.equal(res.status, 401);
      assert.equal(body['error'], 'invalid_credentials');
      const [misconfigured] = eventsSince(from, 'admin.login.misconfigured');
      assert.equal(misconfigured?.['level'], 'error');
      assert.equal(misconfigured?.['actor_username'], ADMIN_USERNAME);
      assert.ok(!JSON.stringify(linesSince(from)).includes('scrypt$1000'), 'no hash in the log');
    } finally {
      await seedAdmin(api.pool);
    }
  });
});

const LOGIN_WINDOW_SECONDS = 8;

describe('login rate limit per client IP (BR-A24, BR-A25; AC-S1-08-03)', () => {
  it('answers 429 to the 4th attempt even with the right password, then 200 after the window', async () => {
    const limitedLog = memoryLogger();
    const limited = await startApi({
      logger: limitedLog.logger,
      // The window must outlast four scrypt checks on a busy machine or CI runner: with 2 s the 4th attempt
      // sometimes landed in a fresh window and got 200 (1 failure in 9 runs, AUD-tl-01).
      rateLimits: { loginPerIp: 3, windowSeconds: LOGIN_WINDOW_SECONDS },
    });
    try {
      await clearTestRedis(limited.redis);
      for (let i = 0; i < 3; i += 1) {
        const { res } = await login(limited, {
          username: ADMIN_USERNAME,
          password: 'wrong-password-x',
        });
        assert.equal(res.status, 401, `attempt ${i + 1}`);
      }
      const { res, body } = await login(limited);
      assert.equal(res.status, 429);
      assert.equal(res.headers.get('cache-control'), PRIVATE);
      const retryAfter = Number(res.headers.get('retry-after'));
      assert.ok(retryAfter >= 1 && retryAfter <= LOGIN_WINDOW_SECONDS, `Retry-After ${retryAfter}`);
      assert.deepEqual(body, {
        error: 'rate_limited',
        limit: 'ip',
        retry_after_seconds: retryAfter,
        request_id: res.headers.get('x-request-id'),
      });
      assert.equal(
        await seriesValue(limited.metrics, 'flashmart_admin_login_attempts_total', {
          result: 'rate_limited',
        }),
        1,
      );
      const [event] = limitedLog.events('admin.login.rate_limited');
      assert.equal(event?.['level'], 'warn');
      assert.equal(event?.['retry_after_s'], retryAfter);

      await sleep(retryAfter * 1_000 + 100);
      assert.equal((await login(limited)).res.status, 200);
    } finally {
      await limited.close();
    }
  });
});

describe('admin routes need a valid token (BR-A12; AC-S1-08-04)', () => {
  it('answers 200 only to a valid token; 401 with WWW-Authenticate and the right reason otherwise', async () => {
    const now = Math.floor(Date.now() / 1000);
    const claims = decodeJwt(token);
    const sign = (secret: string, change: (jwt: SignJWT) => SignJWT = (jwt) => jwt) =>
      change(
        new SignJWT({ username: ADMIN_USERNAME })
          .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
          .setSubject(adminId)
          .setJti(randomUUID())
          .setIssuer('flashmart-api')
          .setAudience('flashmart-admin')
          .setIssuedAt(now)
          .setExpirationTime(now + 900),
      ).sign(new TextEncoder().encode(secret));
    const [header, , signature] = token.split('.');
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const cases: [string, string | undefined, number, string | undefined][] = [
      ['valid', `Bearer ${token}`, 200, undefined],
      ['no header', undefined, 401, 'missing_token'],
      ['Basic', `Basic ${Buffer.from('admin:x').toString('base64')}`, 401, 'missing_token'],
      [
        'expired',
        `Bearer ${await sign(FIXTURE_JWT_SECRET, (jwt) => jwt.setIssuedAt(now - 1_000).setExpirationTime(now - 100))}`,
        401,
        'expired',
      ],
      [
        'other secret',
        `Bearer ${await sign('some-other-secret-0123456789-abcdef')}`,
        401,
        'invalid_token',
      ],
      [
        'alg none',
        `Bearer ${encode({ alg: 'none', typ: 'JWT' })}.${encode(claims)}.`,
        401,
        'invalid_token',
      ],
      [
        'payload changed',
        `Bearer ${header}.${encode({ ...claims, username: 'root' })}.${signature}`,
        401,
        'invalid_token',
      ],
      [
        'other audience',
        `Bearer ${await sign(FIXTURE_JWT_SECRET, (jwt) => jwt.setAudience('flashmart-web'))}`,
        401,
        'invalid_token',
      ],
    ];
    const from = log.lines().length;
    for (const [name, authorization, status, reason] of cases) {
      const before = log.lines().length;
      const res = await fetch(`${api.url}/api/admin/products`, {
        headers: authorization === undefined ? {} : { authorization },
      });
      assert.equal(res.status, status, name);
      assert.equal(res.headers.get('cache-control'), PRIVATE, name);
      if (status === 401) {
        assert.equal(res.headers.get('www-authenticate'), 'Bearer', name);
        assert.deepEqual(await res.json(), {
          error: 'unauthorized',
          request_id: res.headers.get('x-request-id'),
        });
        const [rejected] = eventsSince(before, 'admin.auth.rejected');
        assert.equal(rejected?.['reason'], reason, name);
        assert.equal(rejected?.['route'], '/api/admin/products', name);
        assert.equal(rejected?.['level'], 'warn', name);
      } else {
        await res.arrayBuffer();
      }
    }
    const written = JSON.stringify(linesSince(from));
    for (const [name, authorization] of cases) {
      if (authorization !== undefined) {
        assert.ok(!written.includes(authorization.split(' ')[1] ?? '-'), `${name}: header logged`);
      }
    }
  });
});

describe('GET /api/admin/products (section 3.1)', () => {
  it('lists the 50 products by sku with stock counters and flash sales that have not ended', async () => {
    const res = await adminRequest(api, 'GET', '/api/admin/products', { token });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), PRIVATE);
    const { products } = (await res.json()) as { products: AdminProductView[] };
    assert.equal(products.length, 50);
    assert.deepEqual(
      products.map((p) => p.sku),
      [...products.map((p) => p.sku)].sort(),
    );
    const flash = products.find((p) => p.sku === FLASH_SALE_SKU);
    assert.equal(flash?.initial, 100);
    assert.equal(flash?.flash_sales.length, 1);
    assert.equal(flash?.flash_sales[0]?.product_id, flash?.id);
    const regular = products.find((p) => p.sku === 'FM-0002');
    assert.deepEqual(Object.keys(regular ?? {}).sort(), [
      'available',
      'flash_sales',
      'id',
      'initial',
      'name',
      'price_vnd',
      'sku',
      'updated_at',
    ]);
    assert.deepEqual(regular?.flash_sales, []);
  });
});

describe('PATCH /api/admin/products/:id: price (BR-A31, BR-A50; AC-S1-08-06, AC-S1-14-01)', () => {
  beforeEach(() => clearTestRedis(api.redis));

  it('changes the price, deletes product:{id} and enqueues one cdn-invalidation job', async () => {
    const before = await productRow(api.pool, 'FM-0003');
    assert.equal(before.price_vnd, 690_000);
    // The product is in the Redis cache.
    await fetch(`${api.url}/api/public/products/${before.id}`);
    assert.equal(await api.redis.exists(productCacheKey(before.id)), 1);
    assert.equal((await cdnJobs(api)).length, 0);

    const from = log.lines().length;
    const res = await adminRequest(api, 'PATCH', `/api/admin/products/${before.id}`, {
      token,
      body: { price_vnd: 590_000 },
      headers: { 'x-request-id': 'admin-price-1' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), PRIVATE);
    const body = (await res.json()) as AdminProductUpdate;
    assert.equal(body.price_vnd, 590_000);
    assert.deepEqual(body.changed, ['price_vnd']);
    assert.equal(body.cdn_invalidation, 'queued');
    assert.equal(body.initial, before.initial);
    assert.equal(body.available, before.available);

    const after = await productRow(api.pool, 'FM-0003');
    assert.equal(after.price_vnd, 590_000);
    assert.ok(after.updated_at > before.updated_at, 'updated_at moved');
    assert.equal(await api.redis.exists(productCacheKey(before.id)), 0);

    const jobs = await cdnJobs(api);
    assert.equal(jobs.length, 1);
    const [job] = jobs;
    const data = (job?.data ?? {}) as Record<string, unknown>;
    assert.equal(job?.name, 'cdn-invalidation');
    assert.equal(await job?.getState(), 'waiting');
    assert.deepEqual(Object.keys(data).sort(), [
      'product_id',
      'reason',
      'request_id',
      'requested_at',
    ]);
    assert.equal(data['product_id'], before.id);
    assert.equal(data['reason'], 'product_updated');
    assert.equal(data['request_id'], 'admin-price-1');
    assert.ok(Math.abs(Date.parse(String(data['requested_at'])) - Date.now()) < 5_000);
    assert.equal(job?.opts.attempts, 5);

    // The public route misses the cache and reads the new price.
    const misses =
      (await seriesValue(api.metrics, 'flashmart_cache_requests_total', { result: 'miss' })) ?? 0;
    const view = (await (
      await fetch(`${api.url}/api/public/products/${before.id}`)
    ).json()) as ProductView;
    assert.equal(view.price_vnd, 590_000);
    assert.equal(
      await seriesValue(api.metrics, 'flashmart_cache_requests_total', { result: 'miss' }),
      misses + 1,
    );

    // AC-S1-14-01: exactly one audit line with every field of section 2.8.
    const audit = eventsSince(from, 'admin.product.updated');
    assert.equal(audit.length, 1);
    const line = audit[0] ?? {};
    assert.equal(line['level'], 'info');
    assert.equal(line['msg'], 'admin.product.updated');
    assert.equal(line['request_id'], 'admin-price-1');
    assert.deepEqual(
      {
        actor_id: line['actor_id'],
        actor_username: line['actor_username'],
        actor_session_id: line['actor_session_id'],
        product_id: line['product_id'],
        product_sku: line['product_sku'],
        changed: line['changed'],
        old_price_vnd: line['old_price_vnd'],
        new_price_vnd: line['new_price_vnd'],
        stock_delta: line['stock_delta'],
        old_initial: line['old_initial'],
        new_initial: line['new_initial'],
        old_available: line['old_available'],
        new_available: line['new_available'],
        cdn_invalidation: line['cdn_invalidation'],
      },
      {
        actor_id: adminId,
        actor_username: ADMIN_USERNAME,
        actor_session_id: decodeJwt(token).jti,
        product_id: before.id,
        product_sku: 'FM-0003',
        changed: ['price_vnd'],
        old_price_vnd: 690_000,
        new_price_vnd: 590_000,
        stock_delta: 0,
        old_initial: before.initial,
        new_initial: before.initial,
        old_available: before.available,
        new_available: before.available,
        cdn_invalidation: 'queued',
      },
    );
    for (const value of Object.values(line)) {
      assert.notEqual(typeof value === 'object' && !Array.isArray(value), true, 'flat fields only');
    }
    const written = JSON.stringify(linesSince(from));
    assert.ok(!written.includes(token), 'no token');
    assert.ok(!written.toLowerCase().includes('authorization'), 'no Authorization header');
    assert.equal(
      await seriesValue(api.metrics, 'flashmart_admin_actions_total', { action: 'product_update' }),
      1,
    );
  });
});

describe('PATCH /api/admin/products/:id: stock delta (BR-A31 to BR-A34; AC-S1-08-07, AC-S1-14-02)', () => {
  beforeEach(() => clearTestRedis(api.redis));

  it('moves initial and available together, refuses going below 0, and leaves pending orders alone', async () => {
    const product = await productRow(api.pool, 'FM-0002');
    assert.deepEqual([product.initial, product.available], [5_000, 5_000]);
    const ordered = await fetch(`${api.url}/api/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        customer_ref: 'admin-stock-test',
        items: [{ product_id: product.id, quantity: 10 }],
      }),
    });
    assert.equal(ordered.status, 201);
    const order = (await ordered.json()) as PlacedOrder;
    assert.equal((await productRow(api.pool, 'FM-0002')).available, 4_990);
    await clearTestRedis(api.redis);

    const patch = (stockDelta: number) =>
      adminRequest(api, 'PATCH', `/api/admin/products/${product.id}`, {
        token,
        body: { stock_delta: stockDelta },
      });
    const from = log.lines().length;

    const first = await patch(50);
    assert.equal(first.status, 200);
    const restocked = (await first.json()) as AdminProductUpdate;
    assert.deepEqual([restocked.initial, restocked.available], [5_050, 5_040]);
    assert.equal(restocked.initial - restocked.available, 10, 'the 10 held units stay held');
    assert.deepEqual(restocked.changed, ['stock']);
    assert.equal((await cdnJobs(api)).length, 1);

    const second = await patch(-5_040);
    assert.equal(second.status, 200);
    const emptied = (await second.json()) as AdminProductUpdate;
    assert.deepEqual([emptied.initial, emptied.available], [10, 0]);

    const third = await patch(-5_041);
    assert.equal(third.status, 409);
    assert.equal(third.headers.get('cache-control'), PRIVATE);
    assert.deepEqual(await third.json(), {
      error: 'stock_out_of_range',
      available: 0,
      request_id: third.headers.get('x-request-id'),
    });
    const now = await productRow(api.pool, 'FM-0002');
    assert.deepEqual([now.initial, now.available], [10, 0]);
    assert.equal((await cdnJobs(api)).length, 2, 'no job for the refused change');

    const { rows } = await api.pool.query<{ status: string }>(
      'SELECT status FROM orders WHERE id = $1',
      [order.order_id],
    );
    assert.equal(rows[0]?.status, 'pending_payment');

    // AC-S1-14-02, first line: changed=["stock"], both deltas 50, the price unchanged.
    const [restockLine, emptyLine, ...rest] = eventsSince(from, 'admin.product.updated');
    assert.equal(rest.length, 0, 'no audit line for the 409');
    assert.deepEqual(restockLine?.['changed'], ['stock']);
    assert.equal(restockLine?.['stock_delta'], 50);
    assert.equal(Number(restockLine?.['new_initial']) - Number(restockLine?.['old_initial']), 50);
    assert.equal(
      Number(restockLine?.['new_available']) - Number(restockLine?.['old_available']),
      50,
    );
    assert.equal(restockLine?.['old_price_vnd'], restockLine?.['new_price_vnd']);
    assert.equal(emptyLine?.['old_available'], 5_040);
    assert.equal(emptyLine?.['new_available'], 0);
  });

  it('writes one line for a change of price and stock together, refused as a whole when the stock is out of range', async () => {
    const product = await productRow(api.pool, 'FM-0004');
    const from = log.lines().length;
    const res = await adminRequest(api, 'PATCH', `/api/admin/products/${product.id}`, {
      token,
      body: { price_vnd: product.price_vnd - 10_000, stock_delta: -5 },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as AdminProductUpdate;
    assert.deepEqual(body.changed, ['price_vnd', 'stock']);
    const lines = eventsSince(from, 'admin.product.updated');
    assert.equal(lines.length, 1);
    assert.deepEqual(
      [
        lines[0]?.['old_price_vnd'],
        lines[0]?.['new_price_vnd'],
        lines[0]?.['old_available'],
        lines[0]?.['new_available'],
        lines[0]?.['stock_delta'],
      ],
      [product.price_vnd, product.price_vnd - 10_000, product.available, product.available - 5, -5],
    );

    // BR-A33: the price does not change when the stock part is refused.
    const refused = await adminRequest(api, 'PATCH', `/api/admin/products/${product.id}`, {
      token,
      body: { price_vnd: 123_000, stock_delta: -1_000_000 },
    });
    assert.equal(refused.status, 409);
    assert.equal((await productRow(api.pool, 'FM-0004')).price_vnd, product.price_vnd - 10_000);
  });

  it('runs two concurrent changes of one product one after the other (spec section 5, row 8)', async () => {
    const product = await productRow(api.pool, 'FM-0005');
    const from = log.lines().length;
    const responses = await Promise.all(
      [7, 11].map((stockDelta) =>
        adminRequest(api, 'PATCH', `/api/admin/products/${product.id}`, {
          token,
          body: { stock_delta: stockDelta },
        }),
      ),
    );
    assert.deepEqual(
      responses.map((res) => res.status),
      [200, 200],
    );
    const now = await productRow(api.pool, 'FM-0005');
    assert.equal(now.available, product.available + 18);
    const [first, second] = eventsSince(from, 'admin.product.updated');
    assert.equal(second?.['old_available'], first?.['new_available'], 'serialized by the row lock');
    assert.equal(second?.['new_available'], now.available);
  });
});

describe('PATCH /api/admin/products/:id: bad requests (BR-A30, BR-A35; AC-S1-08-09, AC-S1-14-04)', () => {
  beforeEach(() => clearTestRedis(api.redis));

  it('refuses bad bodies and ids, answers changed=[] for the current price, and changes nothing', async () => {
    const product = await productRow(api.pool, 'FM-0006');
    await fetch(`${api.url}/api/public/products/${product.id}`);
    const from = log.lines().length;
    const path = `/api/admin/products/${product.id}`;
    const bodies: unknown[] = [
      {},
      { price_vnd: 0 },
      { price_vnd: 20_000_001 },
      { price_vnd: 1.5 },
      { price_vnd: '590000' },
      { stock_delta: 0 },
      { stock: 10 },
    ];
    for (const body of bodies) {
      const res = await adminRequest(api, 'PATCH', path, { token, body });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.headers.get('cache-control'), PRIVATE);
      const answer = (await res.json()) as { error: string; problems: string[] };
      assert.equal(answer.error, 'invalid_request');
      assert.ok(answer.problems.length > 0);
      assert.doesNotMatch(answer.problems.join(' '), /590000|20000001/);
    }
    const notUuid = await adminRequest(api, 'PATCH', '/api/admin/products/not-a-uuid', {
      token,
      body: { price_vnd: 590_000 },
    });
    assert.equal(notUuid.status, 404);
    assert.equal(((await notUuid.json()) as { error: string }).error, 'product_not_found');
    const unknown = await adminRequest(api, 'PATCH', `/api/admin/products/${randomUUID()}`, {
      token,
      body: { price_vnd: 590_000 },
    });
    assert.equal(unknown.status, 404);
    assert.equal(((await unknown.json()) as { error: string }).error, 'product_not_found');

    const same = await adminRequest(api, 'PATCH', path, {
      token,
      body: { price_vnd: product.price_vnd },
    });
    assert.equal(same.status, 200);
    const unchanged = (await same.json()) as AdminProductUpdate;
    assert.deepEqual(unchanged.changed, []);
    assert.equal(unchanged.cdn_invalidation, 'not_needed');

    // Database, Redis and queue as before every one of these requests.
    const now = await productRow(api.pool, 'FM-0006');
    assert.deepEqual(now, product);
    assert.equal(await api.redis.exists(productCacheKey(product.id)), 1);
    assert.equal((await cdnJobs(api)).length, 0);
    assert.equal(eventsSince(from, 'admin.product.updated').length, 0);
  });

  it('writes no audit line without a token, and logs admin.auth.rejected instead (AC-S1-14-04)', async () => {
    const product = await productRow(api.pool, 'FM-0006');
    const from = log.lines().length;
    const res = await adminRequest(api, 'PATCH', `/api/admin/products/${product.id}`, {
      body: { price_vnd: 1_000 },
    });
    assert.equal(res.status, 401);
    assert.equal(eventsSince(from, 'admin.product.updated').length, 0);
    const [rejected] = eventsSince(from, 'admin.auth.rejected');
    assert.equal(rejected?.['reason'], 'missing_token');
    assert.equal(rejected?.['route'], '/api/admin/products/:id');
    assert.equal((await productRow(api.pool, 'FM-0006')).price_vnd, product.price_vnd);
  });
});

describe('POST /api/admin/flash-sales (BR-A40 to BR-A44; AC-S1-08-10, AC-S1-08-11, AC-S1-14-03)', () => {
  let productId: string;
  let saleId: string;
  const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

  before(async () => {
    const product = await productRow(api.pool, 'FM-0017');
    assert.equal(product.price_vnd, 790_000);
    productId = product.id;
  });

  it('creates the sale, deletes product:{id}, enqueues one job at once and two at starts_at and ends_at', async () => {
    await clearTestRedis(api.redis);
    await fetch(`${api.url}/api/public/products/${productId}`);
    assert.equal(await api.redis.exists(productCacheKey(productId)), 1);
    const from = log.lines().length;
    const request = {
      product_id: productId,
      sale_price_vnd: 590_000,
      starts_at: minutes(2),
      ends_at: minutes(60),
      per_order_limit: 2,
    };
    const sentAt = Date.now();
    const res = await adminRequest(api, 'POST', '/api/admin/flash-sales', {
      token,
      body: request,
      headers: { 'x-request-id': 'admin-sale-1' },
    });
    const answeredAt = Date.now();
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('cache-control'), PRIVATE);
    const sale = (await res.json()) as Record<string, unknown>;
    saleId = String(sale['id']);
    assert.match(saleId, UUID);
    assert.deepEqual(sale, {
      id: saleId,
      product_id: productId,
      sale_price_vnd: 590_000,
      starts_at: request.starts_at,
      ends_at: request.ends_at,
      per_order_limit: 2,
      cdn_invalidation: 'scheduled',
    });

    const { rows } = await api.pool.query<Record<string, unknown>>(
      'SELECT product_id, sale_price_vnd, starts_at, ends_at, per_order_limit FROM flash_sales WHERE id = $1',
      [saleId],
    );
    assert.deepEqual(rows[0], {
      product_id: productId,
      sale_price_vnd: 590_000,
      starts_at: new Date(request.starts_at),
      ends_at: new Date(request.ends_at),
      per_order_limit: 2,
    });
    assert.equal(await api.redis.exists(productCacheKey(productId)), 0);

    // D35: one job at once, so the product page shows the coming sale now (AC-S1-09-05). Its
    // requested_at is the commit, between sending the request and reading the answer.
    const jobs = (await cdnJobs(api)).sort((a, b) => a.delay - b.delay);
    assert.equal(jobs.length, 3);
    const [immediate, atStart, atEnd] = jobs;
    assert.equal(immediate?.name, 'cdn-invalidation');
    assert.equal(await immediate?.getState(), 'waiting');
    assert.equal(immediate?.delay, 0);
    assert.equal(immediate?.opts.attempts, 5);
    const requestedAt = String((immediate?.data as Record<string, unknown>)['requested_at']);
    assert.ok(
      Date.parse(requestedAt) >= sentAt && Date.parse(requestedAt) <= answeredAt,
      `requested_at ${requestedAt}`,
    );
    assert.deepEqual(immediate?.data, {
      product_id: productId,
      reason: 'flash_sale',
      requested_at: requestedAt,
      request_id: 'admin-sale-1',
    });
    // D5: due at starts_at and at ends_at themselves, with that moment as requested_at (BR-A51).
    for (const [job, moment] of [
      [atStart, request.starts_at],
      [atEnd, request.ends_at],
    ] as const) {
      assert.equal(await job?.getState(), 'delayed');
      const dueAt = (job?.timestamp ?? 0) + (job?.delay ?? 0);
      assert.ok(
        Math.abs(dueAt - Date.parse(moment)) < 1_000,
        `due ${new Date(dueAt).toISOString()}, expected ${moment}`,
      );
      assert.equal(job?.opts.attempts, 5);
      assert.deepEqual(job?.data, {
        product_id: productId,
        reason: 'flash_sale',
        requested_at: moment,
        request_id: 'admin-sale-1',
      });
    }

    // AC-S1-14-03
    const audit = eventsSince(from, 'admin.flash_sale.created');
    assert.equal(audit.length, 1);
    const line = audit[0] ?? {};
    assert.equal(line['level'], 'info');
    assert.equal(line['request_id'], 'admin-sale-1');
    assert.equal(line['actor_id'], adminId);
    assert.equal(line['actor_username'], ADMIN_USERNAME);
    assert.equal(line['actor_session_id'], decodeJwt(token).jti);
    assert.equal(line['flash_sale_id'], saleId);
    assert.equal(line['product_id'], productId);
    assert.equal(line['product_sku'], 'FM-0017');
    assert.equal(line['price_vnd'], 790_000);
    assert.equal(line['sale_price_vnd'], 590_000);
    assert.equal(line['starts_at'], request.starts_at);
    assert.equal(line['ends_at'], request.ends_at);
    assert.equal(line['per_order_limit'], 2);
    assert.equal(line['cdn_invalidation'], 'scheduled');
    assert.equal(
      await seriesValue(api.metrics, 'flashmart_admin_actions_total', {
        action: 'flash_sale_create',
      }),
      1,
    );

    // The admin list shows the sale under the product.
    const listed = (await (
      await adminRequest(api, 'GET', '/api/admin/products', { token })
    ).json()) as { products: AdminProductView[] };
    const product = listed.products.find((p) => p.id === productId);
    assert.deepEqual(
      product?.flash_sales.map((s) => s.id),
      [saleId],
    );
  });

  it('refuses invalid sales and creates no row and no job', async () => {
    await clearTestRedis(api.redis);
    const from = log.lines().length;
    const valid = {
      product_id: productId,
      sale_price_vnd: 590_000,
      starts_at: minutes(120),
      ends_at: minutes(180),
      per_order_limit: 2,
    };
    const cases: [Record<string, unknown>, number, string][] = [
      [{ ...valid, ends_at: valid.starts_at }, 400, 'invalid_request'],
      [{ ...valid, starts_at: minutes(-120), ends_at: minutes(-60) }, 400, 'invalid_request'],
      [
        {
          ...valid,
          ends_at: new Date(Date.parse(valid.starts_at) + 32 * 86_400_000).toISOString(),
        },
        400,
        'invalid_request',
      ],
      [{ ...valid, per_order_limit: 0 }, 400, 'invalid_request'],
      [{ ...valid, per_order_limit: 11 }, 400, 'invalid_request'],
      [{ ...valid, sale_price_vnd: 790_000 }, 409, 'sale_price_not_lower'],
      [{ ...valid, product_id: randomUUID() }, 404, 'product_not_found'],
      // Starts while the sale of the previous test runs.
      [{ ...valid, starts_at: minutes(30), ends_at: minutes(90) }, 409, 'flash_sale_overlap'],
    ];
    for (const [body, status, error] of cases) {
      const res = await adminRequest(api, 'POST', '/api/admin/flash-sales', { token, body });
      assert.equal(res.status, status, JSON.stringify(body));
      assert.equal(res.headers.get('cache-control'), PRIVATE);
      const answer = (await res.json()) as Record<string, unknown>;
      assert.equal(answer['error'], error, JSON.stringify(body));
      if (error === 'invalid_request') assert.ok(Array.isArray(answer['problems']));
      if (error === 'sale_price_not_lower') assert.equal(answer['price_vnd'], 790_000);
      if (error === 'flash_sale_overlap') assert.equal(answer['flash_sale_id'], saleId);
    }
    const { rows } = await api.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM flash_sales WHERE product_id = $1',
      [productId],
    );
    assert.equal(rows[0]?.n, 1);
    assert.equal((await cdnJobs(api)).length, 0);
    assert.equal(eventsSince(from, 'admin.flash_sale.created').length, 0);
  });

  it('keeps the sale and answers 201 enqueue_failed when the immediate job cannot be added (D12, BR-A53)', async () => {
    // Redis takes the two delayed jobs and refuses the one without a delay.
    const refusedLog = memoryLogger();
    const refusing = await startApi({
      logger: refusedLog.logger,
      wrapQueue: (queue) => ({
        add: (name, data, opts) =>
          opts?.delay === undefined
            ? Promise.reject(new Error('add refused by the test'))
            : queue.add(name, data, opts),
        close: () => queue.close(),
      }),
    });
    try {
      await clearTestRedis(refusing.redis);
      const product = await productRow(refusing.pool, 'FM-0018');
      const request = {
        product_id: product.id,
        sale_price_vnd: Math.floor(product.price_vnd / 2),
        starts_at: minutes(5),
        ends_at: minutes(65),
        per_order_limit: 1,
      };
      const res = await adminRequest(refusing, 'POST', '/api/admin/flash-sales', {
        token,
        body: request,
      });
      assert.equal(res.status, 201);
      const sale = (await res.json()) as Record<string, unknown>;
      assert.equal(sale['cdn_invalidation'], 'enqueue_failed');
      // The sale was committed before any job was added, so it stays.
      const { rows } = await refusing.pool.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM flash_sales WHERE id = $1',
        [sale['id']],
      );
      assert.equal(rows[0]?.n, 1);
      // One refused job does not stop the other two.
      const jobs = await cdnJobs(refusing);
      assert.deepEqual(
        jobs.map((job) => (job.data as Record<string, unknown>)['requested_at']).sort(),
        [request.starts_at, request.ends_at],
      );
      assert.equal(
        await seriesValue(refusing.metrics, 'flashmart_queue_enqueue_failures_total', {
          queue: 'cdn-invalidation',
        }),
        1,
      );
      const failed = refusedLog.events('job.enqueue_failed');
      assert.deepEqual(
        failed.map((line) => [line['level'], line['queue'], line['product_id']]),
        [['error', 'cdn-invalidation', product.id]],
      );
      const audit = refusedLog.events('admin.flash_sale.created');
      assert.equal(audit.length, 1);
      assert.equal(audit[0]?.['cdn_invalidation'], 'enqueue_failed');
    } finally {
      await refusing.close();
    }
  });
});

describe('who changed the price, and when (AC-S1-14-05, Sprint 1 part)', () => {
  it('finds both changes of two sessions, in time order, with the query of spec section 2.8', async () => {
    const product = await productRow(api.pool, 'FM-0010');
    const sessions: string[] = [];
    const from = log.lines().length;
    let price = product.price_vnd;
    for (let i = 0; i < 2; i += 1) {
      const sessionToken = await adminToken(api);
      sessions.push(String(decodeJwt(sessionToken).jti));
      const res = await adminRequest(api, 'PATCH', `/api/admin/products/${product.id}`, {
        token: sessionToken,
        body: { price_vnd: price - 10_000 },
      });
      assert.equal(res.status, 200);
      price -= 10_000;
    }
    // Same filter and columns as the PowerShell query: event, product_sku, then the five fields.
    const found = linesSince(from)
      .filter(
        (line) => line['event'] === 'admin.product.updated' && line['product_sku'] === 'FM-0010',
      )
      .map((line) => ({
        time: line['time'],
        actor_username: line['actor_username'],
        actor_session_id: line['actor_session_id'],
        old_price_vnd: line['old_price_vnd'],
        new_price_vnd: line['new_price_vnd'],
      }));
    assert.equal(found.length, 2);
    assert.notEqual(sessions[0], sessions[1]);
    assert.deepEqual(
      found.map((row) => [
        row.actor_username,
        row.actor_session_id,
        row.old_price_vnd,
        row.new_price_vnd,
      ]),
      [
        [ADMIN_USERNAME, sessions[0], product.price_vnd, product.price_vnd - 10_000],
        [ADMIN_USERNAME, sessions[1], product.price_vnd - 10_000, product.price_vnd - 20_000],
      ],
    );
    assert.ok(Date.parse(String(found[0]?.time)) <= Date.parse(String(found[1]?.time)));
  });
});

describe('no cache, no cookie on admin routes (section 3.1; AC-S1-08-16)', () => {
  it('answers private, no-store on success, 4xx and 500, and never logs the login body', async () => {
    const product = await productRow(api.pool, 'FM-0011');
    const from = log.lines().length;
    const requests: [string, string, { token?: string; body?: unknown }][] = [
      ['GET', '/api/admin/products', { token }],
      ['GET', '/api/admin/products', {}],
      ['PATCH', `/api/admin/products/${product.id}`, { token, body: { stock_delta: 1 } }],
      ['PATCH', `/api/admin/products/${product.id}`, { token, body: {} }],
      ['POST', '/api/admin/flash-sales', { token, body: {} }],
      ['POST', '/api/admin/flash-sales', { body: {} }],
      [
        'POST',
        '/api/admin/login',
        { body: { username: ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD } },
      ],
      [
        'POST',
        '/api/admin/login',
        { body: { username: ADMIN_USERNAME, password: 'wrong-but-long-1' } },
      ],
    ];
    for (const [method, path, options] of requests) {
      const res = await adminRequest(api, method, path, options);
      assert.ok(res.status < 500, `${method} ${path}: ${res.status}`);
      assert.equal(res.headers.get('cache-control'), PRIVATE, `${method} ${path}`);
      assert.equal(res.headers.get('set-cookie'), null, `${method} ${path}`);
      await res.arrayBuffer();
    }

    // PostgreSQL down: every admin route answers 500 and keeps private, no-store.
    const ended = createPool(testDatabaseConfig(), silentLogger, 'flashmart-api-test');
    await ended.end();
    const broken = await startApi({ pool: ended, rateLimits: { loginPerIp: 1_000 } });
    try {
      for (const [method, path, options] of [
        ['GET', '/api/admin/products', { token }],
        ['PATCH', `/api/admin/products/${product.id}`, { token, body: { price_vnd: 1_000 } }],
        [
          'POST',
          '/api/admin/flash-sales',
          {
            token,
            body: {
              product_id: product.id,
              sale_price_vnd: 1,
              starts_at: minutesFromNow(1),
              ends_at: minutesFromNow(2),
              per_order_limit: 1,
            },
          },
        ],
        [
          'POST',
          '/api/admin/login',
          { body: { username: ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD } },
        ],
      ] as [string, string, { token?: string; body?: unknown }][]) {
        const res = await adminRequest(broken, method, path, options);
        assert.equal(res.status, 500, `${method} ${path}`);
        assert.equal(res.headers.get('cache-control'), PRIVATE, `${method} ${path}`);
        assert.equal(res.headers.get('set-cookie'), null);
        assert.equal(((await res.json()) as { error: string }).error, 'internal_error');
      }
    } finally {
      await broken.close();
    }
    const written = JSON.stringify(linesSince(from));
    assert.ok(!written.includes(TEST_ADMIN_PASSWORD));
    assert.ok(!written.includes('wrong-but-long-1'));
  });
});

function minutesFromNow(n: number): string {
  return new Date(Date.now() + n * 60_000).toISOString();
}
