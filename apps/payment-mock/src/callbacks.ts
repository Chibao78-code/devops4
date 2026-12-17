// Delivers payment results to the api, like a real gateway's webhook (architecture.md section 5.3):
//   POST CALLBACK_URL with X-Signature = hex(HMAC-SHA256(PAYMENT_HMAC_SECRET, raw body))
// Network errors, timeouts and 5xx are retried with exponential backoff; a 4xx is final.
import { instrumentedFetch, type Chaos, type Logger, type Metrics } from '@flashmart/telemetry';
import { createHmac } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

export const SIGNATURE_HEADER = 'x-signature';

export function sign(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('hex');
}

export interface CallbackPayload {
  provider_txn_id: string;
  session_id: string;
  order_id: string;
  amount_vnd: number;
  status: 'succeeded' | 'failed';
  /** When the gateway decided; the api measures payment confirmation time from here. */
  occurred_at: string;
}

export interface DispatcherOptions {
  url: string;
  secret: string;
  timeoutMs: number;
  maxAttempts: number;
  retryBaseMs: number;
  chaos: Chaos;
  metrics: Metrics;
  logger: Logger;
  random?: () => number;
}

type Attempt = { delivered: true } | { delivered: false; final: boolean; status?: number };

export class CallbackDispatcher {
  readonly #options: DispatcherOptions;
  readonly #random: () => number;
  readonly #running = new Set<Promise<void>>();
  readonly #stop = new AbortController();

  constructor(options: DispatcherOptions) {
    this.#options = options;
    this.#random = options.random ?? Math.random;
  }

  /** Starts delivery in the background; the request that triggered it does not wait. */
  dispatch(payload: CallbackPayload): void {
    const run = this.#run(payload).finally(() => this.#running.delete(run));
    this.#running.add(run);
  }

  /** Deliveries still running, including those waiting to retry. */
  get pending(): number {
    return this.#running.size;
  }

  /** Waits for every running delivery. Used by tests. */
  async idle(): Promise<void> {
    while (this.#running.size > 0) {
      await Promise.all([...this.#running]);
    }
  }

  /** Cancels pending retries and waits for attempts in flight (graceful shutdown). */
  async close(): Promise<void> {
    this.#stop.abort();
    await this.idle();
  }

  async #run(payload: CallbackPayload): Promise<void> {
    const { chaos, logger } = this.#options;
    const fields = { order_id: payload.order_id, provider_txn_id: payload.provider_txn_id };
    if (this.#random() < chaos.value('payment_drop_rate')) {
      logger.warn({ event: 'payment.callback.dropped', ...fields }, 'callback dropped (chaos)');
      return;
    }
    const body = JSON.stringify(payload);
    await this.#deliver(body, fields);
    if (this.#random() < chaos.value('payment_duplicate_rate')) {
      logger.warn(
        { event: 'payment.callback.duplicated', ...fields },
        'callback sent twice (chaos)',
      );
      await this.#deliver(body, fields);
    }
  }

  async #deliver(body: string, fields: Record<string, string>): Promise<void> {
    const { chaos, logger, maxAttempts, retryBaseMs } = this.#options;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const latency = chaos.value('payment_latency_ms');
        if (latency > 0) await sleep(latency, undefined, { signal: this.#stop.signal });

        const result: Attempt =
          this.#random() < chaos.value('payment_error_rate')
            ? { delivered: false, final: false }
            : await this.#send(body);
        if (result.delivered) {
          logger.info(
            { event: 'payment.callback.delivered', attempt, ...fields },
            'callback delivered',
          );
          return;
        }
        if (result.final) {
          logger.error(
            { event: 'payment.callback.rejected', attempt, status: result.status, ...fields },
            'callback rejected by the api',
          );
          return;
        }
        logger.warn(
          { event: 'payment.callback.failed', attempt, status: result.status, ...fields },
          'callback attempt failed',
        );
        if (attempt < maxAttempts) {
          await sleep(retryBaseMs * 2 ** (attempt - 1), undefined, { signal: this.#stop.signal });
        }
      } catch (err) {
        if (this.#stop.signal.aborted) {
          logger.warn(
            { event: 'payment.callback.cancelled', attempt, ...fields },
            'callback cancelled',
          );
          return;
        }
        throw err;
      }
    }
    logger.error(
      { event: 'payment.callback.gave_up', attempts: maxAttempts, ...fields },
      'callback gave up',
    );
  }

  async #send(body: string): Promise<Attempt> {
    const { url, secret, timeoutMs, metrics } = this.#options;
    try {
      const response = await instrumentedFetch(
        metrics,
        { target: 'api', operation: 'payment_callback', timeoutMs },
        url,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', [SIGNATURE_HEADER]: sign(body, secret) },
          body,
        },
      );
      if (response.ok) return { delivered: true };
      return { delivered: false, final: response.status < 500, status: response.status };
    } catch {
      return { delivered: false, final: false };
    }
  }
}
