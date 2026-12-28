import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { describe, it } from 'node:test';
import { Health } from '../src/health.ts';
import { listen } from '../src/internal-server.ts';
import { GracefulShutdown } from '../src/shutdown.ts';
import { memoryLogger } from './helpers.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A server whose /slow requests answer after `delayMs`; /hang never answers. */
async function startServer(delayMs: number) {
  const server = createServer((req, res) => {
    if (req.url === '/hang') return;
    setTimeout(() => res.end('done'), delayMs);
  });
  const { port } = await listen(server, 0, '127.0.0.1');
  return { server, url: `http://127.0.0.1:${port}` };
}

describe('GracefulShutdown', () => {
  it('drains running requests, then runs cleanups in order and exits 0', async () => {
    const { server, url } = await startServer(300);
    const { logger, lines } = memoryLogger();
    const health = new Health();
    const exits: number[] = [];
    const order: string[] = [];
    const shutdown = new GracefulShutdown({ logger, health, exit: (code) => exits.push(code) });
    shutdown.addServer(server);
    shutdown.onCleanup('redis', async () => {
      await sleep(10);
      order.push('redis');
    });
    shutdown.onCleanup('postgres', () => order.push('postgres'));

    const running = fetch(`${url}/slow`).then(async (res) => {
      const result = { status: res.status, body: await res.text() };
      order.push('request');
      return result;
    });
    await sleep(50);
    const done = shutdown.run('SIGTERM');

    assert.equal((await health.readiness()).ready, false, '/readyz must fail at once');
    await assert.rejects(fetch(`${url}/new`), 'new connections are refused');
    assert.deepEqual(await running, { status: 200, body: 'done' });
    await done;

    // The cleanups start only once the running request is answered: payment-mock relies on it,
    // a payment finished during the drain still schedules its callback (BR-P18, D83).
    assert.deepEqual(order, ['request', 'redis', 'postgres']);
    assert.deepEqual(exits, [0]);
    const events = lines().map((line) => line['event']);
    assert.deepEqual(events, ['shutdown.started', 'shutdown.completed']);
  });

  it('cuts connections that outlive the drain timeout', async () => {
    const { server, url } = await startServer(0);
    const { logger, lines } = memoryLogger();
    const exits: number[] = [];
    const shutdown = new GracefulShutdown({
      logger,
      health: new Health(),
      drainTimeoutMs: 100,
      exit: (code) => exits.push(code),
    });
    shutdown.addServer(server);

    const hanging = fetch(`${url}/hang`).catch((err: unknown) => err);
    await sleep(50);
    const started = Date.now();
    await shutdown.run('SIGTERM');

    assert.ok(Date.now() - started < 1000);
    assert.ok((await hanging) instanceof Error, 'the hanging request is cut');
    assert.deepEqual(exits, [0]);
    assert.ok(lines().some((line) => line['event'] === 'shutdown.drain_timeout'));
  });

  it('exits 1 when a cleanup fails, after running the others', async () => {
    const { logger, lines } = memoryLogger();
    const exits: number[] = [];
    const ran: string[] = [];
    const shutdown = new GracefulShutdown({
      logger,
      health: new Health(),
      exit: (code) => exits.push(code),
    });
    shutdown.onCleanup('queue', () => {
      throw new Error('worker close failed');
    });
    shutdown.onCleanup('postgres', () => ran.push('postgres'));

    await shutdown.run('SIGTERM');
    assert.deepEqual(ran, ['postgres']);
    assert.deepEqual(exits, [1]);
    const failed = lines().find((line) => line['event'] === 'shutdown.cleanup_failed');
    assert.equal(failed?.['cleanup'], 'queue');
  });

  it('runs only once when signalled twice', async () => {
    const { logger } = memoryLogger();
    const exits: number[] = [];
    const shutdown = new GracefulShutdown({
      logger,
      health: new Health(),
      exit: (code) => exits.push(code),
    });
    await Promise.all([shutdown.run('SIGTERM'), shutdown.run('SIGINT')]);
    assert.deepEqual(exits, [0]);
  });
});
