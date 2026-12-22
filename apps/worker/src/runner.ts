// One attempt of a job (spec BR-P61, BR-P64, BR-P65): validate the payload, run the handler inside the
// request context of the payload and, with tracing on, in a CONSUMER span that continues the trace of
// the producer (trace_context in the job data, plan 13.1), then write exactly one finishing log line (`job.completed` or
// `job.failed`) and one observation of flashmart_queue_job_duration_seconds{queue, status}.
import { JOB_SCHEMAS, traceContextOf, type JobPayload, type QueueName } from '@flashmart/jobs';
import { runWithRequestContext, withConsumerSpan, type Logger } from '@flashmart/telemetry';
import { UnrecoverableError, type Job } from 'bullmq';
import type { JobStatus, WorkerMetrics } from './metrics.ts';

export interface Attempt {
  /** 1 for the first run of the job. */
  number: number;
  max: number;
  /** True when BullMQ runs the job again if this attempt throws a retryable error. */
  willRetry: boolean;
}

export interface JobResult {
  /** Short fixed word logged as `result`, e.g. `expired` or `not_pending`. */
  result: string;
}

export type JobHandler<Q extends QueueName> = (
  payload: JobPayload<Q>,
  job: Job,
  attempt: Attempt,
) => Promise<JobResult>;

export interface RunnerDeps {
  logger: Logger;
  metrics: WorkerMetrics;
}

/** Results where the job found data it did not expect and did nothing: logged as warn (section 7.2). */
const WARN_RESULTS = new Set(['order_not_found', 'order_not_paid']);

/** Same test as BullMQ's Job.shouldRetryJob. */
function isUnrecoverable(err: unknown): boolean {
  return (
    err instanceof UnrecoverableError || (err instanceof Error && err.name === 'UnrecoverableError')
  );
}

export function jobProcessor<Q extends QueueName>(
  queue: Q,
  handler: JobHandler<Q>,
  { logger, metrics }: RunnerDeps,
): (job: Job) => Promise<JobResult> {
  return async (job) => {
    const started = performance.now();
    const max = job.opts.attempts ?? 1;
    const attempt: Attempt = {
      number: job.attemptsMade + 1,
      max,
      willRetry: job.attemptsMade + 1 < max,
    };
    const fields = { queue, job_id: job.id, attempt: attempt.number };
    const parsed = JOB_SCHEMAS[queue].safeParse(job.data);
    const requestId = parsed.success
      ? (parsed.data as { request_id?: string }).request_id
      : undefined;

    const run = async (): Promise<JobResult> => {
      try {
        if (!parsed.success) {
          // Paths and messages only: payload values (an e-mail address) never reach the log.
          const problems = parsed.error.issues.map(
            (issue) => `${issue.path.join('.') || '(payload)'}: ${issue.message}`,
          );
          throw new UnrecoverableError(`invalid ${queue} payload: ${problems.join('; ')}`);
        }
        const outcome = await handler(parsed.data as JobPayload<Q>, job, attempt);
        const seconds = (performance.now() - started) / 1000;
        metrics.jobDuration.observe({ queue, status: 'completed' }, seconds);
        // business-metrics runs every 30 s: its successes stay out of the info log (section 6.6).
        const level =
          queue === 'business-metrics'
            ? 'debug'
            : WARN_RESULTS.has(outcome.result)
              ? 'warn'
              : 'info';
        logger[level](
          {
            event: 'job.completed',
            ...fields,
            duration_ms: Math.round(seconds * 1000),
            result: outcome.result,
          },
          'job.completed',
        );
        return outcome;
      } catch (err) {
        const seconds = (performance.now() - started) / 1000;
        const willRetry = attempt.willRetry && !isUnrecoverable(err);
        const status: JobStatus = willRetry ? 'retried' : 'failed';
        metrics.jobDuration.observe({ queue, status }, seconds);
        logger[willRetry ? 'warn' : 'error'](
          {
            event: 'job.failed',
            ...fields,
            max_attempts: max,
            will_retry: willRetry,
            duration_ms: Math.round(seconds * 1000),
            err,
          },
          'job.failed',
        );
        throw err;
      }
    };
    const attributes = {
      'messaging.message.id': job.id ?? '',
      'flashmart.job.attempt': attempt.number,
    };
    return withConsumerSpan(queue, traceContextOf(job.data), attributes, () =>
      requestId === undefined ? run() : runWithRequestContext({ requestId }, run),
    );
  };
}
