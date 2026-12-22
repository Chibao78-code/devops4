import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { fetchSeries, parseArgs, streamReport } from '../src/loki-streams.ts';

describe('streamReport (S3-03)', () => {
  it('counts streams per service and accepts env, service and container', () => {
    const report = streamReport([
      { env: 'local', service: 'api', container: 'api' },
      { env: 'local', service: 'worker', container: 'flashmart-worker-1' },
      { env: 'local', service: 'api', container: 'flashmart-api-2' },
    ]);
    assert.equal(report.total, 3);
    assert.deepEqual(report.perService, [
      ['api', 2],
      ['worker', 1],
    ]);
    assert.deepEqual(report.problems, []);
  });

  it('reports a request_id label once, with the services that carry it', () => {
    const report = streamReport([
      { env: 'local', service: 'api', container: 'api', request_id: 'r1' },
      { env: 'local', service: 'api', container: 'api', request_id: 'r2' },
      { env: 'local', service: 'payment-mock', container: 'p', request_id: 'r1', filename: 'x' },
    ]);
    assert.deepEqual(report.problems, [
      'label filename on streams of payment-mock: only env, service, container may be labels',
      'label request_id on streams of api, payment-mock: only env, service, container may be labels',
    ]);
  });
});

describe('parseArgs of loki-streams', () => {
  it('needs an http(s) Loki URL and a window of 1 to 10080 minutes', () => {
    assert.deepEqual(parseArgs(['--loki', 'http://127.0.0.1:13100/']).options, {
      loki: 'http://127.0.0.1:13100',
      sinceMinutes: 15,
    });
    assert.deepEqual(parseArgs([]).problems, ['--loki is required']);
    assert.deepEqual(parseArgs(['--loki', 'ftp://x', '--since', '0']).problems, [
      '--loki must be http(s)://host:port',
      '--since must be 1 to 10080 minutes',
    ]);
    assert.deepEqual(parseArgs(['--loki']).problems, [
      '--loki needs a value',
      '--loki is required',
    ]);
  });
});

describe('fetchSeries', () => {
  it('asks /loki/api/v1/series for every stream with a service in the window, in nanoseconds', async () => {
    let seen: URL | undefined;
    const server = createServer((req, res) => {
      seen = new URL(req.url ?? '/', 'http://localhost');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'success', data: [{ env: 'local', service: 'api' }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const now = new Date('2026-12-22T00:10:00Z');
      const series = await fetchSeries({ loki: `http://127.0.0.1:${port}`, sinceMinutes: 10 }, now);
      assert.deepEqual(series, [{ env: 'local', service: 'api' }]);
      assert.equal(seen?.pathname, '/loki/api/v1/series');
      assert.equal(seen?.searchParams.get('match[]'), '{service=~".+"}');
      const end = BigInt(now.getTime()) * 1_000_000n;
      assert.equal(seen?.searchParams.get('end'), String(end));
      assert.equal(seen?.searchParams.get('start'), String(end - 600_000_000_000n));
    } finally {
      server.close();
    }
  });
});
