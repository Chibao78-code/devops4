import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { CACHEABLE_ERROR_CACHE_CONTROL, makeErrorsCacheable } from '../src/chaos-http.ts';

type Answer = (res: ServerResponse) => void;

const answers: Record<string, Answer> = {
  // Express style: setHeader, then end() writes the head implicitly.
  '/implicit-500': (res) => {
    res.statusCode = 500;
    res.setHeader('cache-control', 'no-store');
    res.end('{}');
  },
  // Plain Node style: the policy is passed to writeHead.
  '/explicit-503': (res) => {
    res.writeHead(503, { 'Cache-Control': 'no-store', 'content-type': 'application/json' });
    res.end('{}');
  },
  '/ok': (res) => {
    res.writeHead(200, { 'cache-control': 's-maxage=30' });
    res.end('{}');
  },
  '/not-found': (res) => {
    res.statusCode = 404;
    res.setHeader('cache-control', 'no-store');
    res.end('{}');
  },
};

let url = '';
let patch = true;
const server = createServer((req, res) => {
  if (patch) makeErrorsCacheable(res);
  (answers[req.url ?? ''] ?? answers['/not-found'])?.(res);
});

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe('makeErrorsCacheable (chaos switch cache_errors)', () => {
  it('makes 5xx answers cacheable, whichever way the head is written', async () => {
    patch = true;
    for (const path of ['/implicit-500', '/explicit-503']) {
      const res = await fetch(url + path);
      assert.ok(res.status >= 500);
      assert.equal(res.headers.get('cache-control'), CACHEABLE_ERROR_CACHE_CONTROL, path);
    }
  });

  it('keeps the policy of 2xx and 4xx answers', async () => {
    patch = true;
    assert.equal((await fetch(`${url}/ok`)).headers.get('cache-control'), 's-maxage=30');
    assert.equal((await fetch(`${url}/not-found`)).headers.get('cache-control'), 'no-store');
  });

  it('changes nothing when it is not applied', async () => {
    patch = false;
    assert.equal((await fetch(`${url}/implicit-500`)).headers.get('cache-control'), 'no-store');
  });
});
