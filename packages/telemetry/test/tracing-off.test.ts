// Tracing is opt-in (plan 13.1): without OTEL_EXPORTER_OTLP_ENDPOINT nothing changes. The child
// processes run the real register-tracing.ts against a fake OTLP receiver.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { closeServer, listen } from '../src/internal-server.ts';
import { createMetrics } from '../src/metrics.ts';
import {
  currentTraceCarrier,
  currentTraceId,
  tracingEnabled,
  withConsumerSpan,
} from '../src/tracing.ts';
import { memoryLogger } from './helpers.ts';

const run = promisify(execFile);
const REGISTER = new URL('../src/register-tracing.ts', import.meta.url).href;

// The child: a span through the public API, ended, then flushed by shutdownTracing().
const CHILD = `
import { trace } from '@opentelemetry/api';
import { shutdownTracing } from '@flashmart/telemetry';
const span = trace.getTracer('child').startSpan('child-span');
console.log(JSON.stringify({ recording: span.isRecording() }));
span.end();
await shutdownTracing();
`;

interface Received {
  path: string;
  body: string;
}

function childEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env = { ...process.env, ...extra };
  if (!('OTEL_EXPORTER_OTLP_ENDPOINT' in extra)) delete env['OTEL_EXPORTER_OTLP_ENDPOINT'];
  return env;
}

describe('tracing is opt-in by OTEL_EXPORTER_OTLP_ENDPOINT', () => {
  const received: Received[] = [];
  const receiver = createServer((req: IncomingMessage, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    req.on('end', () => {
      received.push({ path: req.url ?? '', body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  let endpoint = '';

  before(async () => {
    await listen(receiver, 0, '127.0.0.1');
    endpoint = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;
  });
  after(() => closeServer(receiver));

  it('is off when the variable is unset or empty', () => {
    assert.equal(tracingEnabled({}), false);
    assert.equal(tracingEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: ' ' }), false);
    assert.equal(tracingEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://tempo:4318' }), true);
  });

  it('changes nothing in this process: no trace id, no carrier, Prometheus text format', async () => {
    const { logger, lines } = memoryLogger();
    await withConsumerSpan('email', undefined, {}, () => {
      logger.info('in a job');
      assert.equal(currentTraceId(), undefined);
      assert.equal(currentTraceCarrier(), undefined);
      return Promise.resolve();
    });
    assert.equal(lines()[0]?.['trace_id'], undefined);
    const metrics = createMetrics({ version: '1', commit: 'c', defaultMetrics: false });
    assert.equal(metrics.exemplars, false);
    assert.match(metrics.registry.contentType, /^text\/plain/);
  });

  it('starts no SDK without the variable, even with register-tracing loaded', async () => {
    const { stdout } = await run(
      process.execPath,
      ['--import', REGISTER, '--input-type=module', '-e', CHILD],
      { cwd: new URL('..', import.meta.url), env: childEnv({}) },
    );
    assert.deepEqual(JSON.parse(stdout.trim()), { recording: false });
    assert.equal(received.length, 0);
  });

  it('sends spans to <endpoint>/v1/traces when the variable is set, and nothing else', async () => {
    const { stdout } = await run(
      process.execPath,
      ['--import', REGISTER, '--input-type=module', '-e', CHILD],
      {
        cwd: new URL('..', import.meta.url),
        env: childEnv({
          OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
          VERSION: '9.9.9',
          APP_ENV: 'local',
        }),
      },
    );
    assert.deepEqual(JSON.parse(stdout.trim()), { recording: true });
    assert.deepEqual(
      received.map((r) => r.path),
      ['/v1/traces'],
    );
    const body = received[0]?.body ?? '';
    assert.match(body, /"child-span"/);
    assert.match(body, /"service\.name","value":\{"stringValue":"telemetry"\}/);
    assert.match(body, /"service\.version","value":\{"stringValue":"9\.9\.9"\}/);
  });
});
