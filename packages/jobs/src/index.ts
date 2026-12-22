// @flashmart/jobs: the shared contract of the job queues (docs/specs/payments-and-jobs.md section 6,
// TL decision D11). The api produces jobs with it, the worker consumes and produces them with it.
export { QUEUE, QUEUE_NAMES, type QueueName } from './queues.ts';
export {
  businessMetricsJobSchema,
  CDN_INVALIDATION_REASONS,
  cdnInvalidationJobSchema,
  EMAIL_KINDS,
  emailJobSchema,
  JOB_SCHEMAS,
  MAX_EMAIL_SUBJECT_LENGTH,
  MAX_EMAIL_TEXT_LENGTH,
  orderJobSchema,
  REQUEST_ID_PATTERN,
  type CdnInvalidationJob,
  type CdnInvalidationReason,
  type EmailJob,
  type EmailKind,
  type JobPayload,
  type OrderJob,
} from './schemas.ts';
export {
  BUSINESS_METRICS_EVERY_MS,
  BUSINESS_METRICS_SCHEDULER_ID,
  CONCURRENCY,
  JOB_OPTIONS,
  RETENTION,
} from './options.ts';
export {
  cdnInvalidationJob,
  confirmationEmailJob,
  confirmationEmailJobId,
  confirmationMessageId,
  isValidCustomJobId,
  orderExpiryJob,
  orderExpiryJobId,
  orderPaidJob,
  orderPaidJobId,
  payloadRequestId,
  type JobSpec,
} from './jobs.ts';
export {
  ENQUEUE_TIMEOUT_MS,
  EnqueueTimeoutError,
  JobProducer,
  type JobProducerOptions,
  type QueueClient,
} from './producer.ts';
export { TRACE_CONTEXT_FIELD, traceContextOf, withTraceContext } from './trace.ts';
