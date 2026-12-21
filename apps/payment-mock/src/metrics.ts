// payment-mock metrics on top of the shared HTTP, client, chaos and build metrics of telemetry.
import { Counter, type Registry } from '@flashmart/telemetry';
import { PAYMENT_STATUSES } from './sessions.ts';

export function createPaymentMockMetrics(registry: Registry) {
  // TL decision D3 (spec Q-02): the gateway's own count of payments is the denominator of the
  // "payment confirmation" SLI, so callbacks that never reach the api (dropped, gave up, lost on a
  // restart) still show up.
  const sessionsCompleted = new Counter({
    name: 'flashmart_payment_sessions_completed_total',
    help: 'Payment sessions completed at the gateway, by status: succeeded, failed.',
    labelNames: ['status'],
    registers: [registry],
  });
  // Both series exist from the start, so rates and ratios work before the first payment.
  for (const status of PAYMENT_STATUSES) {
    sessionsCompleted.inc({ status }, 0);
  }
  return { sessionsCompleted };
}

export type PaymentMockMetrics = ReturnType<typeof createPaymentMockMetrics>;
