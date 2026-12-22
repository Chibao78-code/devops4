// Tracing with the SDK on, in this test process only (node --test runs each file in its own process):
// context through a job, request_id on the span, trace_id in log lines and as an exemplar.
import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import { runWithRequestContext } from '../src/context.ts';
import { httpTelemetry, type RoutedRequest } from '../src/http.ts';
import { createMetrics } from '../src/metrics.ts';
import {
  currentTraceCarrier,
  currentTraceId,
  traceCarrierFrom,
  withConsumerSpan,
  withProducerSpan,
  type TraceCarrier,
} from '../src/tracing.ts';
import { memoryLogger } from './helpers.ts';

const exporter = new InMemorySpanExporter();
// SimpleSpanProcessor exports after the span ends, asynchronously: flush before reading.
const processor = new SimpleSpanProcessor({ exporter });
const sdk = new NodeSDK({
  spanProcessors: [processor],
  instrumentations: [],
});
sdk.start();
after(() => sdk.shutdown());

const tracer = trace.getTracer('test');
const spanNamed = async (name: string) => {
  await processor.forceFlush();
  const span = exporter.getFinishedSpans().find((s) => s.name === name);
  assert.ok(span, `span ${name} was exported`);
  return span;
};

describe('tracing with the SDK started', () => {
  beforeEach(() => exporter.reset());

  it('carries the trace from a request through a job to a follow-up job', async () => {
    const { logger, lines } = memoryLogger();
    let stored: unknown;
    let rootTraceId = '';

    await tracer.startActiveSpan('POST /api/orders', async (root) => {
      rootTraceId = root.spanContext().traceId;
      await withProducerSpan('order-paid', {}, (carrier) => {
        // What BullMQ keeps in Redis: JSON.
        stored = JSON.parse(JSON.stringify({ order_id: 'o-1', trace_context: carrier }));
        return Promise.resolve();
      });
      root.end();
    });

    // Later, in the worker process.
    const carrier = traceCarrierFrom((stored as { trace_context: unknown }).trace_context);
    assert.ok(carrier);
    let followUp: TraceCarrier | undefined;
    await withConsumerSpan('order-paid', carrier, { 'messaging.message.id': '7' }, () =>
      runWithRequestContext({ requestId: 'req-1' }, async () => {
        logger.info({ event: 'job.completed' }, 'job.completed');
        await withProducerSpan('email', {}, (next) => {
          followUp = next;
          return Promise.resolve();
        });
      }),
    );
    await withConsumerSpan('email', followUp, {}, () => Promise.resolve());

    const producer = await spanNamed('order-paid publish');
    const consumer = await spanNamed('order-paid process');
    const email = await spanNamed('email process');
    assert.equal(producer.kind, SpanKind.PRODUCER);
    assert.equal(consumer.kind, SpanKind.CONSUMER);
    for (const span of [producer, consumer, await spanNamed('email publish'), email]) {
      assert.equal(span.spanContext().traceId, rootTraceId, span.name);
    }
    assert.equal(consumer.parentSpanContext?.spanId, producer.spanContext().spanId);
    assert.equal(consumer.attributes['request_id'], 'req-1');
    assert.equal(consumer.attributes['messaging.destination.name'], 'order-paid');
    assert.equal(consumer.attributes['messaging.message.id'], '7');

    const line = lines().find((l) => l['event'] === 'job.completed');
    assert.equal(line?.['trace_id'], rootTraceId);
    assert.equal(line?.['request_id'], 'req-1');
  });

  it('marks a failed job span as an error and rethrows', async () => {
    await assert.rejects(
      withConsumerSpan('email', undefined, {}, () => Promise.reject(new Error('smtp down'))),
      /smtp down/,
    );
    const span = await spanNamed('email process');
    assert.equal(span.status.code, SpanStatusCode.ERROR);
    assert.equal(span.status.message, 'smtp down');
    assert.equal(span.events[0]?.name, 'exception');
    assert.equal(span.parentSpanContext, undefined, 'no carrier: a new trace');
  });

  it('ignores a malformed carrier instead of failing the job', () => {
    assert.equal(traceCarrierFrom({ traceparent: 'not-a-traceparent' }), undefined);
    assert.equal(traceCarrierFrom('00-abc'), undefined);
    assert.equal(traceCarrierFrom(null), undefined);
    const ok = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
    assert.deepEqual(traceCarrierFrom({ traceparent: ok, tracestate: 1 }), { traceparent: ok });
  });

  it('gives the active span and the log line the same trace id, none outside a span', async () => {
    const { logger, lines } = memoryLogger();
    assert.equal(currentTraceId(), undefined);
    assert.equal(currentTraceCarrier(), undefined);
    logger.info('outside');
    tracer.startActiveSpan('inside', (span) => {
      logger.info('inside');
      assert.match(currentTraceCarrier()?.traceparent ?? '', /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
      span.end();
    });
    const [outside, inside] = lines();
    assert.equal(outside?.['trace_id'], undefined);
    assert.equal(inside?.['trace_id'], (await spanNamed('inside')).spanContext().traceId);
  });

  it('adds a trace_id exemplar to the HTTP histogram in OpenMetrics format', async () => {
    const metrics = createMetrics({
      version: '1',
      commit: 'c',
      defaultMetrics: false,
      exemplars: true,
    });
    assert.match(metrics.registry.contentType, /^application\/openmetrics-text/);
    const { logger } = memoryLogger();
    const listeners: (() => void)[] = [];
    const res = {
      statusCode: 200,
      writableFinished: true,
      once: (_event: string, fn: () => void) => listeners.push(fn),
      on: (_event: string, fn: () => void) => listeners.push(fn),
    };
    let traceId = '';
    tracer.startActiveSpan('GET /api/public/products', (span) => {
      traceId = span.spanContext().traceId;
      const req = {
        method: 'GET',
        url: '/x',
        headers: {},
        route: { path: '/api/public/products' },
      };
      httpTelemetry({ metrics, logger })(req as unknown as RoutedRequest, res as never, () => {});
      span.end();
    });
    listeners.forEach((fn) => fn());
    const text = await metrics.registry.metrics();
    assert.match(
      text,
      new RegExp(
        `http_server_request_duration_seconds_bucket\\{[^}]*\\} 1 # \\{trace_id="${traceId}"\\}`,
      ),
    );
  });
});
