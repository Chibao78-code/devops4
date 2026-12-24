// The production build of web (next build, standalone server.js) against a fake api: ISR and
// revalidate, Cache-Control per route (TL decision D26), no cookies, request ids, error pages,
// metrics, the internal port and graceful shutdown (docs/specs/S1-09-web.md section 7).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { FakeApi, fakeProduct } from './support/fake-api.ts';
import { buildWeb, WebServer } from './support/web-server.ts';

const TOKEN = `test-revalidate-${randomUUID()}`;
const NO_STORE = 'private, no-cache, no-store, max-age=0, must-revalidate';
const UUID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

const api = new FakeApi();
let server = '';
let web: WebServer;

const tag = (id: string) => `product:${id}`;

/** A product the fake api knows, with its own id so each test starts uncached. */
function newProduct(price = 1_990_000): string {
  const id = randomUUID();
  api.products.set(id, fakeProduct(id, 'FM-0007', price));
  return id;
}

function revalidate(body: unknown, headers: Record<string, string> = {}, method = 'POST') {
  return fetch(`${web.internalUrl}/internal/revalidate`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', ...headers },
    body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function metricValue(name: string, labels: Record<string, string>): Promise<number> {
  const text = await (await fetch(`${web.internalUrl}/metrics`)).text();
  const wanted = Object.entries(labels).map(([key, value]) => `${key}="${value}"`);
  const line = text
    .split('\n')
    .find((l) => l.startsWith(`${name}{`) && wanted.every((pair) => l.includes(pair)));
  return line === undefined ? 0 : Number(line.slice(line.lastIndexOf(' ') + 1));
}

/** The metric once it reached `expected` (it is updated when the response ends), or its last value. */
async function metricReaching(
  name: string,
  labels: Record<string, string>,
  expected: number,
): Promise<number> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const value = await metricValue(name, labels);
    if (value >= expected || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

before(async () => {
  await api.start();
  server = buildWeb();
  web = await WebServer.start({ server, apiUrl: api.url, token: TOKEN });
});

after(async () => {
  await web?.kill();
  await api.stop();
});

describe('product page (ISR)', () => {
  it('renders once, forwards x-request-id, then serves the cache (AC-S1-09-10)', async () => {
    const id = newProduct();
    const first = await fetch(`${web.appUrl}/products/${id}`, {
      headers: { 'x-request-id': 'it-r1' },
    });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('x-request-id'), 'it-r1');
    assert.equal(first.headers.get('cache-control'), 's-maxage=600, stale-while-revalidate=60');
    assert.equal(first.headers.get('set-cookie'), null);
    assert.match(await first.text(), /1\.990\.000/);
    assert.deepEqual(
      api.callsFor(id).map((call) => call.requestId),
      ['it-r1'],
    );

    const second = await fetch(`${web.appUrl}/products/${id}`, {
      headers: { 'x-request-id': 'it-r2' },
    });
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('x-request-id'), 'it-r2');
    assert.equal(second.headers.get('cache-control'), 's-maxage=600, stale-while-revalidate=60');
    await second.text();
    assert.equal(api.callsFor(id).length, 1, 'the second request is served from the cache');

    const [access] = await web.waitForLogs(
      (line) => line['msg'] === 'request completed' && line['request_id'] === 'it-r1',
    );
    assert.equal((access?.['http'] as { route?: string } | undefined)?.route, '/products/:id');
  });

  it('answers 404 for a malformed id without calling the api', async () => {
    const before = api.calls.length;
    const res = await fetch(`${web.appUrl}/products/khong-phai-uuid`);
    assert.equal(res.status, 404);
    assert.match(await res.text(), /Không tìm thấy trang/);
    assert.equal(api.calls.length, before);
  });

  it('answers 404 when the api does not know the product', async () => {
    const id = randomUUID();
    const res = await fetch(`${web.appUrl}/products/${id}`);
    assert.equal(res.status, 404);
    await res.text();
    assert.equal(api.callsFor(id).length, 1);
  });

  it('writes no cache file to disk for any product path, known or not (AUD-web-01)', async () => {
    // Every distinct /products/<anything> used to leave .html, .rsc, .meta and segment files on the
    // disk of the server, so anyone could fill the disk with made-up ids. The cache lives in the
    // bounded memory cache of Next.js instead.
    const appDir = dirname(server);
    const cacheDirs = [
      join(appDir, '.next', 'server', 'route-cache'),
      join(appDir, '.next', 'cache'),
    ];
    const before = countFiles(cacheDirs);
    assert.equal((await fetch(`${web.appUrl}/products/${newProduct()}`)).status, 200);
    for (let i = 0; i < 5; i += 1) {
      const unknown = await fetch(`${web.appUrl}/products/${randomUUID()}`);
      assert.equal(unknown.status, 404);
      await unknown.text();
      const malformed = await fetch(`${web.appUrl}/products/no-such-product-${i}`);
      assert.equal(malformed.status, 404);
      await malformed.text();
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(countFiles(cacheDirs), before);
  });
});

/** Files below the given directories; a missing directory counts as empty. */
function countFiles(dirs: string[]): number {
  return dirs
    .filter((dir) => existsSync(dir))
    .flatMap((dir) => readdirSync(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile()).length;
}

describe('revalidate (AC-S1-09-14)', () => {
  it('shows new data on the very next request', async () => {
    const id = newProduct(1_990_000);
    const cached = await fetch(`${web.appUrl}/products/${id}`);
    assert.match(await cached.text(), /1\.990\.000/);
    api.products.set(id, fakeProduct(id, 'FM-0007', 2_490_000));

    const res = await revalidate({ tags: [tag(id)] }, { 'x-request-id': 'it-reval-1' });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), { revalidated: [tag(id)] });

    const fresh = await fetch(`${web.appUrl}/products/${id}`);
    const html = await fresh.text();
    assert.match(html, /2\.490\.000/);
    assert.doesNotMatch(html, /1\.990\.000/);
    assert.equal(api.callsFor(id).length, 2, 'exactly one more api call, made by the re-render');
    const [logged] = await web.waitForLogs(
      (line) => line['event'] === 'cache.revalidated' && line['request_id'] === 'it-reval-1',
    );
    assert.deepEqual(logged?.['tags'], [tag(id)]);
    assert.equal(logged?.['tags_count'], 1);
  });

  it('checks method, token and body in that order, and counts each result', async () => {
    const counts = async () => ({
      unauthorized: await metricValue('flashmart_revalidations_total', { result: 'unauthorized' }),
      invalid: await metricValue('flashmart_revalidations_total', { result: 'invalid' }),
    });
    const start = await counts();

    const noHeader = await fetch(`${web.internalUrl}/internal/revalidate`, {
      method: 'POST',
      body: JSON.stringify({ tags: [tag(randomUUID())] }),
    });
    assert.equal(noHeader.status, 401);
    assert.deepEqual(await noHeader.json(), { error: 'unauthorized' });
    const wrong = await revalidate({ tags: [tag(randomUUID())] }, { authorization: 'Bearer nope' });
    assert.equal(wrong.status, 401);
    await wrong.text();

    const eleven = Array.from({ length: 11 }, () => tag(randomUUID()));
    const same = tag(randomUUID());
    const bodies: unknown[] = [
      {},
      { tags: [] },
      { tags: eleven },
      { tags: ['product:abc'] },
      { tags: [same, same] },
      { tags: [tag(randomUUID())], extra: true },
      JSON.stringify({ tags: [tag(randomUUID())], pad: 'x'.repeat(5 * 1024) }),
    ];
    for (const body of bodies) {
      const res = await revalidate(body);
      assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
      const answer = (await res.json()) as { error: string; problems: string[] };
      assert.equal(answer.error, 'invalid_request');
      assert.ok(answer.problems.length > 0);
    }
    const get = await revalidate(undefined, {}, 'GET');
    assert.equal(get.status, 405);
    await get.text();

    const end = await counts();
    assert.equal(end.unauthorized - start.unauthorized, 2);
    assert.equal(end.invalid - start.invalid, 7);
    assert.ok(!web.output.some((line) => line.includes(TOKEN)), 'the token never reaches a log');
  });
});

describe('internal routes stay internal (AC-S1-09-15)', () => {
  it('answers 404 on the app port without the right token, for every method', async () => {
    const id = newProduct();
    await (await fetch(`${web.appUrl}/products/${id}`)).text();
    const revalidatedBefore = web.events('cache.revalidated').length;
    const variants: Record<string, string>[] = [{}, { authorization: 'Bearer wrong-token-value' }];
    for (const method of ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
      for (const headers of variants) {
        const res = await fetch(`${web.appUrl}/internal/revalidate`, {
          method,
          headers,
          body: ['GET', 'OPTIONS'].includes(method)
            ? undefined
            : JSON.stringify({ tags: [tag(id)] }),
        });
        assert.equal(res.status, 404, `${method} ${JSON.stringify(headers)}`);
        await res.text();
      }
    }
    for (const path of ['/metrics', '/healthz', '/readyz', '/internal/chaos']) {
      const res = await fetch(`${web.appUrl}${path}`);
      assert.equal(res.status, 404, path);
      await res.text();
    }
    assert.equal(web.events('cache.revalidated').length, revalidatedBefore);
    await (await fetch(`${web.appUrl}/products/${id}`)).text();
    assert.equal(api.callsFor(id).length, 1, 'the page is still served from the cache');
  });

  it('answers 404 for /internal/chaos on the internal port (no chaos switches in version 1)', async () => {
    const res = await fetch(`${web.internalUrl}/internal/chaos`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: 'not_found' });
  });
});

describe('render errors (AC-S1-09-09)', () => {
  it('answers 500 with no-store and shows the request id, logs and counts the error', async () => {
    const id = newProduct();
    api.behaviour.set(id, { kind: 'status', status: 500 });
    const before = await metricValue('flashmart_page_render_errors_total', {
      route: '/products/:id',
      render_type: 'request',
    });
    const res = await fetch(`${web.appUrl}/products/${id}`, {
      headers: { 'x-request-id': 'it-err-1' },
    });
    assert.equal(res.status, 500);
    const cacheControl = res.headers.get('cache-control') ?? '';
    assert.match(cacheControl, /no-store/);
    assert.doesNotMatch(cacheControl, /s-maxage|public/);
    const html = await res.text();
    // The server sends an error shell; error.tsx renders in the browser from this digest
    // (the E2E suite checks the text on screen).
    assert.match(html, /\{\\"digest\\":\\"it-err-1\\"\}/);

    const logged = await web.waitForLogs(
      (line) => line['event'] === 'page.render_failed' && line['request_id'] === 'it-err-1',
    );
    assert.equal(logged.length, 1);
    assert.equal(logged[0]?.['digest'], 'it-err-1');
    assert.equal(logged[0]?.['render_type'], 'request');
    assert.equal(logged[0]?.['route'], '/products/:id');
    const failed = await web.waitForLogs(
      (line) => line['event'] === 'api.request_failed' && line['request_id'] === 'it-err-1',
    );
    assert.equal(failed.length, 1);
    assert.equal(failed[0]?.['status_code'], 500);
    const after = await metricReaching(
      'flashmart_page_render_errors_total',
      { route: '/products/:id', render_type: 'request' },
      before + 1,
    );
    assert.equal(after - before, 1);

    // The api is back: the next request renders the page (nothing bad was cached).
    api.behaviour.delete(id);
    const recovered = await fetch(`${web.appUrl}/products/${id}`);
    assert.equal(recovered.status, 200);
    await recovered.text();
  });

  it('answers 500, not the old page, when a revalidated page cannot be rendered again', async () => {
    const id = newProduct();
    await (await fetch(`${web.appUrl}/products/${id}`)).text();
    const reval = await revalidate({ tags: [tag(id)] });
    assert.equal(reval.status, 200);
    await reval.text();
    api.behaviour.set(id, { kind: 'status', status: 503 });

    const res = await fetch(`${web.appUrl}/products/${id}`, {
      headers: { 'x-request-id': 'it-err-2' },
    });
    assert.equal(res.status, 500);
    assert.match(res.headers.get('cache-control') ?? '', /no-store/);
    await res.text();
    const logged = await web.waitForLogs(
      (line) => line['event'] === 'page.render_failed' && line['request_id'] === 'it-err-2',
    );
    assert.deepEqual(
      logged.map((line) => line['render_type']),
      ['request'],
    );
    api.behaviour.delete(id);
  });
});

describe('headers per route (AC-S1-09-11)', () => {
  it('marks the dynamic pages private and never sets a cookie', async () => {
    const paths = [
      `/checkout?product_id=${randomUUID()}&quantity=1`,
      `/orders/${randomUUID()}`,
      '/admin',
    ];
    for (const path of paths) {
      const res = await fetch(`${web.appUrl}${path}`);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get('cache-control'), NO_STORE, path);
      assert.equal(res.headers.get('set-cookie'), null, path);
      assert.equal(res.headers.get('x-powered-by'), null, path);
      await res.text();
    }
    const admin = await fetch(`${web.appUrl}/admin`);
    assert.equal(admin.headers.get('x-frame-options'), 'DENY');
    assert.equal(admin.headers.get('referrer-policy'), 'no-referrer');
    await admin.text();
  });

  it('serves the home page shell, static files and images with their cache headers', async () => {
    const home = await fetch(`${web.appUrl}/`);
    assert.equal(home.status, 200);
    assert.equal(home.headers.get('cache-control'), 's-maxage=30, stale-while-revalidate=630');
    assert.equal(home.headers.get('set-cookie'), null);
    const html = await home.text();
    const script = /src="(\/_next\/static\/[^"]+\.js)"/.exec(html)?.[1];
    assert.ok(script, 'the home page loads a script from /_next/static/');

    const asset = await fetch(`${web.appUrl}${script}`);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    await asset.arrayBuffer();

    const image = await fetch(`${web.appUrl}/images/products/fm-0001.svg`);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('cache-control'), 'public, max-age=86400');
    assert.match(await image.text(), /FM-0001/);

    const favicon = await fetch(`${web.appUrl}/favicon.ico`);
    assert.equal(favicon.status, 200);
    await favicon.arrayBuffer();
  });
});

describe('metrics and health (AC-S1-09-16)', () => {
  it('labels requests by route template, never with an id', async () => {
    await (await fetch(`${web.appUrl}/no/such/page`)).text();
    await metricReaching('http_server_request_duration_seconds_count', { route: 'unmatched' }, 1);
    const text = await (await fetch(`${web.internalUrl}/metrics`)).text();
    const routes = new Set(
      [...text.matchAll(/^http_server_request_duration_seconds_count\{[^}]*route="([^"]+)"/gm)].map(
        (match) => match[1],
      ),
    );
    for (const route of [
      '/',
      '/products/:id',
      '/checkout',
      '/orders/:id',
      '/admin',
      '/_next/static/*',
      '/images/*',
      '/favicon.ico',
      '/internal/revalidate',
      'unmatched',
    ]) {
      assert.ok(routes.has(route), `route ${route} in ${[...routes].join(', ')}`);
    }
    for (const line of text.split('\n').filter((l) => !l.startsWith('#'))) {
      const labels = line.slice(0, line.lastIndexOf(' '));
      assert.doesNotMatch(labels, UUID_IN_TEXT, line);
    }
    assert.match(text, /flashmart_build_info\{version="9\.9\.9-test",commit="testsha"\} 1/);
    assert.match(text, /flashmart_revalidations_total\{result="revalidated"\}/);
  });

  it('answers /healthz and /readyz', async () => {
    assert.deepEqual(await (await fetch(`${web.internalUrl}/healthz`)).json(), { status: 'ok' });
    assert.equal((await fetch(`${web.internalUrl}/readyz`)).status, 200);
  });

  it('writes no access log line for /_next/static/* and one for a page', async () => {
    const id = randomUUID();
    await (
      await fetch(`${web.appUrl}/orders/${id}`, { headers: { 'x-request-id': 'it-log-1' } })
    ).text();
    const mine = await web.waitForLogs(
      (line) => line['msg'] === 'request completed' && line['request_id'] === 'it-log-1',
    );
    assert.equal(mine.length, 1);
    const lines = web.logs.filter((line) => line['msg'] === 'request completed');
    assert.ok(
      !lines.some((line) => (line['http'] as { route?: string }).route === '/_next/static/*'),
    );
  });
});

describe('graceful shutdown (AC-S1-09-16, BR-W72)', () => {
  it('turns /readyz to 503, finishes the running request and exits 0', async () => {
    const own = await WebServer.start({ server, apiUrl: api.url, token: TOKEN });
    try {
      const id = newProduct();
      api.behaviour.set(id, { kind: 'delay', ms: 1_500 });
      const slow = fetch(`${own.appUrl}/products/${id}`);
      // Wait until the render is waiting for the api.
      while (api.callsFor(id).length === 0) await new Promise((resolve) => setTimeout(resolve, 20));

      const started = Date.now();
      const exited = own.terminate();
      await new Promise((resolve) => setTimeout(resolve, 200));
      const ready = await fetch(`${own.internalUrl}/readyz`);
      assert.equal(ready.status, 503);
      await ready.text();

      const res = await slow;
      assert.equal(res.status, 200);
      await res.text();
      assert.equal(await exited, 0);
      assert.ok(Date.now() - started < 20_000);
      const completed = await own.waitForLogs((line) => line['event'] === 'shutdown.completed');
      assert.equal(completed.length, 1);
      assert.equal(completed[0]?.['exit_code'], 0);
    } finally {
      await own.kill();
    }
  });
});
