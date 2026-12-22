// Trace context through a real job (plan 13.1): the api's JobProducer stores it in the job data, the
// worker's jobProcessor continues the trace. The SDK runs in this test process only.
import { JobProducer, TRACE_CONTEXT_FIELD } from '@flashmart/jobs';
import { currentTraceId, runWithRequestContext } from '@flashmart/telemetry';
import { SpanKind, trace } from '@opentelemetry/api';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import type { Redis } from 'ioredis';
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { jobProcessor } from '../../src/runner.ts';
import { fakeJob, memoryLogger, testMetrics } from '../helpers.ts';

const exporter = new InMemorySpanExporter();
const processor = new SimpleSpanProcessor({ exporter });
const sdk = new NodeSDK({ spanProcessors: [processor], instrumentations: [] });
sdk.start();
after(() => sdk.shutdown());

const orderId = 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c';

describe('trace context through BullMQ job data', () => {
  it('continues the trace of the request that enqueued the job, with its request_id', async () => {
    const added: { name: string; data: unknown }[] = [];
    const log = memoryLogger();
    const producer = new JobProducer({
      connection: {} as Redis,
      logger: log.logger,
      registry: testMetrics().metrics.registry,
      createQueue: () => ({
        add: (name, data) => {
          added.push({ name, data });
          return Promise.resolve();
        },
        close: () => Promise.resolve(),
      }),
    });

    let requestTraceId = '';
    await trace.getTracer('test').startActiveSpan('POST /api/payments/callback', async (span) => {
      requestTraceId = span.spanContext().traceId;
      await runWithRequestContext({ requestId: 'req-42' }, () =>
        producer.enqueueOrderPaid(orderId),
      );
      span.end();
    });

    const data = added[0]?.data as Record<string, unknown>;
    assert.match(
      (data[TRACE_CONTEXT_FIELD] as { traceparent: string }).traceparent,
      new RegExp(`^00-${requestTraceId}-[0-9a-f]{16}-01$`),
    );

    // The worker side, as BullMQ hands the job over: JSON from Redis.
    let traceInHandler: string | undefined;
    const process = jobProcessor(
      'order-paid',
      () => {
        traceInHandler = currentTraceId();
        log.logger.info({ event: 'order.paid_seen' }, 'order.paid_seen');
        return Promise.resolve({ result: 'email_queued' });
      },
      { logger: log.logger, metrics: testMetrics().workerMetrics },
    );
    await process(fakeJob(JSON.parse(JSON.stringify(data)), { id: 'job-1' }));

    assert.equal(traceInHandler, requestTraceId);
    await processor.forceFlush();
    const spans = exporter.getFinishedSpans();
    const publish = spans.find((s) => s.name === 'order-paid publish');
    const consume = spans.find((s) => s.name === 'order-paid process');
    assert.ok(publish && consume);
    assert.equal(consume.kind, SpanKind.CONSUMER);
    assert.equal(consume.spanContext().traceId, requestTraceId);
    assert.equal(consume.parentSpanContext?.spanId, publish.spanContext().spanId);
    assert.equal(consume.attributes['request_id'], 'req-42');
    assert.equal(consume.attributes['messaging.message.id'], 'job-1');
    const line = log.lines().find((l) => l['event'] === 'order.paid_seen');
    assert.equal(line?.['trace_id'], requestTraceId);
    assert.equal(line?.['request_id'], 'req-42');
  });
});
