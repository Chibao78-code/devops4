// Client for the payment gateway (payment-mock). Version 1 waits up to PAYMENT_TIMEOUT_MS = 10 s on
// purpose: game day GD-2 shows why a timeout that long hurts checkout (architecture.md section 5.2).
import { instrumentedFetch, isTimeout, type Metrics } from '@flashmart/telemetry';
import { z } from 'zod';

export const paymentSessionSchema = z.object({
  session_id: z.string().min(1),
  /** Same-origin path; Caddy routes /pay/* to payment-mock (S1-10). */
  pay_url: z.string().startsWith('/pay/'),
});

export type PaymentSession = z.output<typeof paymentSessionSchema>;

export class PaymentProviderError extends Error {
  readonly timedOut: boolean;

  constructor(message: string, options: { cause?: unknown; timedOut?: boolean } = {}) {
    super(message, { cause: options.cause });
    this.name = 'PaymentProviderError';
    this.timedOut = options.timedOut ?? false;
  }
}

export interface PaymentClientOptions {
  baseUrl: string;
  timeoutMs: number;
  metrics: Metrics;
}

export class PaymentClient {
  readonly #options: PaymentClientOptions;

  constructor(options: PaymentClientOptions) {
    this.#options = options;
  }

  async createSession(input: {
    orderId: string;
    amountVnd: number;
    returnUrl: string;
    /** The order's expires_at: the session closes with the order (BR-P02, A-03). */
    expiresAt: Date;
  }): Promise<PaymentSession> {
    const { baseUrl, timeoutMs, metrics } = this.#options;
    let response;
    try {
      response = await instrumentedFetch(
        metrics,
        { target: 'payment-mock', operation: 'create_session', timeoutMs },
        new URL('/sessions', baseUrl),
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            order_id: input.orderId,
            amount_vnd: input.amountVnd,
            return_url: input.returnUrl,
            expires_at: input.expiresAt.toISOString(),
          }),
        },
      );
    } catch (err) {
      throw new PaymentProviderError('payment session request failed', {
        cause: err,
        timedOut: isTimeout(err),
      });
    }
    if (!response.ok) {
      throw new PaymentProviderError(`payment-mock answered ${response.status}`);
    }
    let body: unknown;
    try {
      body = JSON.parse(response.body);
    } catch (err) {
      throw new PaymentProviderError('payment-mock answered invalid JSON', { cause: err });
    }
    const session = paymentSessionSchema.safeParse(body);
    if (!session.success) {
      throw new PaymentProviderError('payment-mock answered an unexpected session');
    }
    return session.data;
  }
}
