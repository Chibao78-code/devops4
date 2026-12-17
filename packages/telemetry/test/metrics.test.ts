import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMetrics, HTTP_DURATION_BUCKETS } from '../src/metrics.ts';
import { seriesValue, testMetrics } from './helpers.ts';

describe('createMetrics', () => {
  it('exposes flashmart_build_info = 1 with version and commit', async () => {
    const metrics = testMetrics();
    assert.equal(
      await seriesValue(metrics, 'flashmart_build_info', { version: '1.2.3', commit: 'abc1234' }),
      1,
    );
  });

  it('uses the HTTP buckets of architecture.md section 7.1', async () => {
    assert.deepEqual(
      HTTP_DURATION_BUCKETS,
      [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    );
    const metrics = testMetrics();
    metrics.httpServerDuration.observe({ method: 'GET', route: '/x', status_code: '200' }, 0.2);
    const text = await metrics.registry.metrics();
    assert.match(
      text,
      /http_server_request_duration_seconds_bucket\{le="0.25",method="GET",route="\/x",status_code="200"\} 1/,
    );
    assert.match(
      text,
      /http_server_request_duration_seconds_bucket\{le="0.1",method="GET",route="\/x",status_code="200"\} 0/,
    );
  });

  it('registers the shared metric names', async () => {
    const text = await testMetrics().registry.metrics();
    for (const name of [
      'http_server_request_duration_seconds',
      'http_server_active_requests',
      'flashmart_http_client_request_duration_seconds',
      'flashmart_build_info',
      'flashmart_chaos_fault_enabled',
    ]) {
      assert.match(text, new RegExp(`# TYPE ${name} `), name);
    }
  });

  it('adds the Node.js runtime metrics by default', async () => {
    const text = await createMetrics({ version: 'v', commit: 'c' }).registry.metrics();
    assert.match(text, /nodejs_eventloop_lag_seconds/);
    assert.match(text, /process_resident_memory_bytes|nodejs_heap_size_used_bytes/);
  });
});
