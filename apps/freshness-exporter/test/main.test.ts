// The real entry point as a child process: /metrics, /healthz and /readyz on the internal port
// (architecture.md section 7.5). The SIGTERM path is GracefulShutdown of telemetry (its own tests)
// plus FreshnessExporter.stop() (freshness.test.ts).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { product, PRODUCT_A, startFakeApi, type FakeApi } from './helpers.ts';

async function freePort(): Promise<number> {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  server.close();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return address.port;
}

async function waitFor(url: string, status: number, timeoutMs = 10_000): Promise<Response> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await fetch(url);
      if (response.status === status) return response;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) throw new Error(`${url} did not answer ${status}`);
    await sleep(100);
  }
}

describe('freshness-exporter process', () => {
  let origin: FakeApi;
  let cdn: FakeApi;
  let port: number;
  let child: ReturnType<typeof spawn>;
  let output = '';

  before(async () => {
    origin = await startFakeApi([product(PRODUCT_A, 1_000)]);
    cdn = await startFakeApi([product(PRODUCT_A, 2_000)]);
    port = await freePort();
    child = spawn(process.execPath, ['src/main.ts'], {
      cwd: new URL('..', import.meta.url),
      env: {
        ...process.env,
        INTERNAL_PORT: String(port),
        FRESHNESS_CDN_BASE_URL: cdn.url,
        FRESHNESS_ORIGIN_BASE_URL: origin.url,
        FRESHNESS_INTERVAL_SECONDS: '5',
        FRESHNESS_TIMEOUT_MS: '1000',
        LOG_LEVEL: 'info',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    child.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
  });

  after(async () => {
    if (child.exitCode === null) child.kill('SIGKILL');
    await origin.close();
    await cdn.close();
  });

  it('serves health, readiness after the first comparison, and the freshness metrics', async () => {
    await waitFor(`http://127.0.0.1:${port}/healthz`, 200);
    await waitFor(`http://127.0.0.1:${port}/readyz`, 200);
    const text = await (await fetch(`http://127.0.0.1:${port}/metrics`)).text();
    assert.match(text, /^flashmart_cdn_probe_success\{object="product_list"\} 1$/m);
    assert.match(text, /^flashmart_cdn_probe_success\{object="product_flash"\} 1$/m);
    assert.match(text, /^flashmart_cdn_stale_seconds\{object="product_flash"\} 0$/m);
    assert.match(text, /^flashmart_build_info\{version="0\.0\.0-dev",commit="unknown"\} 1$/m);
    assert.match(output, /"event":"freshness.stale"/);
  });
});
