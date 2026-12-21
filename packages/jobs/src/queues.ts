// Queue names (docs/specs/payments-and-jobs.md section 6.1, BR-P60). Each kind of job has its own
// queue, and the queue name is the value of the `queue` metric label, so that label has five values.
export const QUEUE = {
  orderExpiry: 'order-expiry',
  orderPaid: 'order-paid',
  email: 'email',
  cdnInvalidation: 'cdn-invalidation',
  businessMetrics: 'business-metrics',
} as const;

export type QueueName = (typeof QUEUE)[keyof typeof QUEUE];

export const QUEUE_NAMES: readonly QueueName[] = Object.values(QUEUE);
