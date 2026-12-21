// Delivers payment results to the api like a real gateway's webhook (spec sections 3.5 and 4).
//   POST API_CALLBACK_URL   body: the PaymentCallback JSON, serialized once per session (BR-P11)
//   X-Timestamp: 1799141413                        Unix seconds when this attempt was signed
//   X-Signature: sha256=<hex HMAC-SHA256(PAYMENT_HMAC_SECRET, X-Timestamp + "." + body)>
//   X-Callback-Attempt: 2                          not signed, only for logs
//   x-request-id: <request_id of POST /sessions>   one id for the whole order journey (BR-P17)
// Only a 2xx answer ends the delivery. Any other status, a network error or a timeout is retried
// after min(BASE * 2^(n-1), MAX) until the last attempt (BR-P13, BR-P14).
import {
  instrumentedFetch,
  isTimeout,
  runWithRequestContext,
  type Chaos,
  type Logger,
  type Metrics,
} from '@flashmart/telemetry';
import { createHmac } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { CallbackEnd, PaymentStatus } from './sessions.ts';

export const TIMESTAMP_HEADER = 'x-timestamp';
export const SIGNATURE_HEADER = 'x-signature';
export const ATTEMPT_HEADER = 'x-callback-attempt';

/**
 * `sha256=` + lowercase hex HMAC-SHA256 of the ASCII timestamp, a dot and the raw body, keyed with
 * the UTF-8 bytes of the secret (BR-P21). The timestamp is signed, so nobody can put a fresh
 * timestamp on an old body.
 */
export function signCallback(timestamp: string, body: string, secret: string): string {
  const hmac = createHmac('sha256', secret).update(`${timestamp}.`).update(body);
  return `sha256=${hmac.digest('hex')}`;
}

/** Body of POST /api/payments/callback (`PaymentCallback` in payment-mock-openapi.yaml). */
export interface CallbackPayload {
  provider_txn_id: string;
  session_id: string;
  order_id: string;
  status: PaymentStatus;
  amount_vnd: number;
  /** UTC with milliseconds, when the gateway recorded the outcome. */
  completed_at: string;
}

/** The six fields in contract order. Serialized once: every attempt sends these bytes (BR-P11). */
export function serializeCallback(payload: CallbackPayload): string {
  return JSON.stringify({
    provider_txn_id: payload.provider_txn_id,
    session_id: payload.session_id,
    order_id: payload.order_id,
    status: payload.status,
    amount_vnd: payload.amount_vnd,
    completed_at: payload.completed_at,
  });
}

/** Wait before attempt n + 1 once attempt n failed: min(BASE * 2^(n-1), MAX), no jitter (A-05). */
export function backoffMs(attempt: number, baseMs: number, maxMs: number): number {
  return Math.min(baseMs * 2 ** (attempt - 1), maxMs);
}

type DeliveryEnd = Exclude<CallbackEnd, 'dropped'>;

export interface CallbackDelivery {
  sessionId: string;
  orderId: string;
  providerTxnId: string;
  /** request_id of the session (BR-P05): the header and the logs of every attempt carry it. */
  requestId: string;
  body: string;
  /** Called once when the delivery ends, also when a shutdown abandons it. */
  onEnd?: (end: DeliveryEnd) => void;
}

export interface DispatcherOptions {
  url: string;
  secret: string;
  /** Sent as User-Agent: flashmart-payment-mock/<version>. */
  version: string;
  delayMs: number;
  timeoutMs: number;
  maxAttempts: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  chaos: Chaos;
  metrics: Metrics;
  logger: Logger;
  /** Source of the chaos decisions; tests make it deterministic (BR-P55). */
  random?: () => number;
  /** Clock of X-Timestamp. */
  now?: () => number;
}

type AttemptResult =
  | { ok: true; statusCode: number; durationMs: number }
  | { ok: false; reason: string; statusCode: number | null; durationMs: number };

function ids(delivery: CallbackDelivery) {
  return {
    order_id: delivery.orderId,
    session_id: delivery.sessionId,
    provider_txn_id: delivery.providerTxnId,
  };
}

export class CallbackDispatcher {
  readonly #options: DispatcherOptions;
  readonly #random: () => number;
  readonly #now: () => number;
  readonly #userAgent: string;
  readonly #running = new Set<Promise<void>>();
  readonly #stop = new AbortController();
  #abandoned = 0;

  constructor(options: DispatcherOptions) {
    this.#options = options;
    this.#random = options.random ?? Math.random;
    this.#now = options.now ?? Date.now;
    this.#userAgent = `flashmart-payment-mock/${options.version}`;
  }

  /**
   * Called once per completed session. Chaos may drop the callback, decided here once (BR-P54);
   * otherwise delivery starts in the background after `delayMs` (BR-P10).
   */
  dispatch(delivery: CallbackDelivery): 'scheduled' | 'dropped' {
    const { chaos, logger } = this.#options;
    return runWithRequestContext({ requestId: delivery.requestId }, (): 'scheduled' | 'dropped' => {
      if (this.#random() < chaos.value('payment_drop_rate')) {
        logger.warn(
          { event: 'payment.callback.dropped', ...ids(delivery) },
          'payment.callback.dropped',
        );
        return 'dropped';
      }
      const run: Promise<void> = this.#run(delivery)
        // A bug must not take the gateway and every other session down with it.
        .catch((err: unknown): DeliveryEnd => {
          logger.error({ err, ...ids(delivery) }, 'callback delivery failed');
          return 'gave_up';
        })
        .then((end) => delivery.onEnd?.(end))
        .finally(() => this.#running.delete(run));
      this.#running.add(run);
      return 'scheduled';
    });
  }

  /** Deliveries not finished yet, including those waiting for their next attempt. */
  get pending(): number {
    return this.#running.size;
  }

  /** Waits until every delivery has ended. Used by tests. */
  async idle(): Promise<void> {
    while (this.#running.size > 0) {
      await Promise.all([...this.#running]);
    }
  }

  /**
   * Shutdown (BR-P18): no attempt starts any more. Deliveries waiting for their delay or their next
   * attempt are abandoned (the orders expire, A-01); an attempt already in flight finishes.
   */
  async close(): Promise<void> {
    this.#stop.abort();
    await this.idle();
    if (this.#abandoned > 0) {
      this.#options.logger.warn(
        { event: 'payment.callback.abandoned', count: this.#abandoned },
        'payment.callback.abandoned',
      );
    }
  }

  async #run(delivery: CallbackDelivery): Promise<DeliveryEnd> {
    const { chaos, logger, delayMs, maxAttempts, backoffBaseMs, backoffMaxMs } = this.#options;
    const { signal } = this.#stop;
    try {
      await sleep(delayMs, undefined, { signal });
      for (let attempt = 1; ; attempt++) {
        // Chaos latency comes before the attempt and is not part of its timeout (BR-P12).
        const latency = chaos.value('payment_latency_ms');
        if (latency > 0) await sleep(latency, undefined, { signal });
        signal.throwIfAborted();

        const result: AttemptResult =
          this.#random() < chaos.value('payment_error_rate')
            ? { ok: false, reason: 'chaos_error', statusCode: null, durationMs: 0 }
            : await this.#send(delivery, attempt);
        if (result.ok) {
          this.#logDelivered(delivery, attempt, result, false);
          if (!signal.aborted && this.#random() < chaos.value('payment_duplicate_rate')) {
            await this.#sendDuplicate(delivery, attempt + 1);
          }
          return 'delivered';
        }

        const next = attempt < maxAttempts ? backoffMs(attempt, backoffBaseMs, backoffMaxMs) : null;
        this.#logFailed(delivery, attempt, result, next);
        if (next === null) {
          logger.error(
            { event: 'payment.callback.gave_up', ...ids(delivery), attempts: attempt },
            'payment.callback.gave_up',
          );
          return 'gave_up';
        }
        await sleep(next, undefined, { signal });
      }
    } catch (err) {
      if (!signal.aborted) throw err;
      this.#abandoned += 1;
      return 'abandoned';
    }
  }

  /**
   * The chaos copy (BR-P53, A-22): one more request right after a 2xx, same body, new timestamp and
   * signature, next attempt number. It is never retried and gets no chaos delay or error.
   */
  async #sendDuplicate(delivery: CallbackDelivery, attempt: number): Promise<void> {
    const result = await this.#send(delivery, attempt);
    if (result.ok) {
      this.#logDelivered(delivery, attempt, result, true);
    } else {
      this.#logFailed(delivery, attempt, result, null);
    }
  }

  async #send(delivery: CallbackDelivery, attempt: number): Promise<AttemptResult> {
    const { url, secret, timeoutMs, metrics } = this.#options;
    const timestamp = String(Math.floor(this.#now() / 1000));
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    try {
      // instrumentedFetch records flashmart_http_client_request_duration_seconds{target="api",
      // operation="payment_callback"} (TL decision D4) and adds x-request-id from the context.
      const response = await instrumentedFetch(
        metrics,
        { target: 'api', operation: 'payment_callback', timeoutMs },
        url,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'user-agent': this.#userAgent,
            [TIMESTAMP_HEADER]: timestamp,
            [SIGNATURE_HEADER]: signCallback(timestamp, delivery.body, secret),
            [ATTEMPT_HEADER]: String(attempt),
          },
          body: delivery.body,
        },
      );
      return response.ok
        ? { ok: true, statusCode: response.status, durationMs: elapsed() }
        : {
            ok: false,
            reason: `http_${response.status}`,
            statusCode: response.status,
            durationMs: elapsed(),
          };
    } catch (err) {
      return {
        ok: false,
        reason: isTimeout(err) ? 'timeout' : 'network',
        statusCode: null,
        durationMs: elapsed(),
      };
    }
  }

  #logDelivered(
    delivery: CallbackDelivery,
    attempt: number,
    result: { statusCode: number; durationMs: number },
    chaosDuplicate: boolean,
  ): void {
    this.#options.logger.info(
      {
        event: 'payment.callback.delivered',
        ...ids(delivery),
        attempt,
        status_code: result.statusCode,
        duration_ms: result.durationMs,
        chaos_duplicate: chaosDuplicate,
      },
      'payment.callback.delivered',
    );
  }

  #logFailed(
    delivery: CallbackDelivery,
    attempt: number,
    result: { reason: string; statusCode: number | null; durationMs: number },
    nextAttemptInMs: number | null,
  ): void {
    this.#options.logger.warn(
      {
        event: 'payment.callback.attempt_failed',
        ...ids(delivery),
        attempt,
        status_code: result.statusCode,
        duration_ms: result.durationMs,
        reason: result.reason,
        next_attempt_in_ms: nextAttemptInMs,
      },
      'payment.callback.attempt_failed',
    );
  }
}
