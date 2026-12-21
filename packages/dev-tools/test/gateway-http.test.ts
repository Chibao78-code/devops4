import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { describe, it } from 'node:test';
import { STUB_HEADER } from '../src/gateway-checks.ts';
import { createSender, startStubWeb } from '../src/gateway-http.ts';

/** A port that nothing listens on: bind, read the port, close. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe('createSender and startStubWeb', () => {
  it('sends the path exactly as written and the stub records it', async () => {
    const stub = await startStubWeb('127.0.0.1', 0);
    try {
      const base = `http://127.0.0.1:${stub.address.port}`;
      const send = createSender({ gatewayUrl: base, metricsUrl: base, adminUrl: base });
      const res = await send({
        target: 'gateway',
        method: 'POST',
        path: '/pay/../%69nternal//x',
        headers: { 'x-request-id': ['first', 'second'] },
        body: '{}',
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers[STUB_HEADER], 'web');
      const [seen] = stub.seen();
      assert.equal(seen?.method, 'POST');
      assert.equal(seen?.url, '/pay/../%69nternal//x');
      // node:http joins repeated request headers of this kind with ", ".
      assert.equal(seen?.headers['x-request-id'], 'first, second');
    } finally {
      await stub.close();
    }
  });

  it('rejects when nothing listens', async () => {
    const base = `http://127.0.0.1:${await closedPort()}`;
    const send = createSender({ gatewayUrl: base, metricsUrl: base, adminUrl: base });
    await assert.rejects(send({ target: 'admin', method: 'GET', path: '/config/' }), {
      code: 'ECONNREFUSED',
    });
  });
});
