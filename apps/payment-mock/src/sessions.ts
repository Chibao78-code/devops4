// Payment sessions, kept in memory (spec section 3.2, A-01): a restart loses every session and every
// callback still waiting, like a gateway outage would; the orders then expire (S1-07).
//   open --complete(succeeded)--> succeeded
//   open --complete(failed)-----> failed
//   open --now >= expires_at----> expired   (derived when read, no callback)
import { randomBytes, randomUUID } from 'node:crypto';

export const PAYMENT_STATUSES = ['succeeded', 'failed'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export type SessionStatus = 'open' | PaymentStatus;
/** What a reader sees: an open session read after expires_at is expired. */
export type SessionState = SessionStatus | 'expired';
export type CallbackEnd = 'dropped' | 'delivered' | 'gave_up' | 'abandoned';
export type CallbackState = 'none' | 'scheduled' | CallbackEnd;

export interface Session {
  id: string;
  orderId: string;
  amountVnd: number;
  /** Same-origin path the browser returns to after paying, e.g. /orders/<id>. */
  returnUrl: string;
  /** Epoch milliseconds, like the other times of a session. */
  expiresAt: number;
  createdAt: number;
  /** x-request-id of POST /sessions, sent again with every callback (BR-P05, BR-P17). */
  requestId: string;
  status: SessionStatus;
  providerTxnId?: string;
  completedAt?: number;
  callback: CallbackState;
  /** When the callback delivery ended (delivered, gave up, dropped or abandoned). */
  callbackEndedAt?: number;
}

export interface NewSession {
  orderId: string;
  amountVnd: number;
  returnUrl: string;
  expiresAt: number;
  requestId: string;
}

export type OpenResult = { kind: 'created' | 'reused'; session: Session } | { kind: 'conflict' };

export type CompleteResult =
  | { kind: 'completed'; session: Session; providerTxnId: string; completedAt: number }
  | { kind: 'already_completed'; session: Session }
  | { kind: 'expired'; session: Session };

/**
 * A finished session is forgotten this long after the later of expires_at and the end of its
 * callback (BR-P08).
 */
export const SESSION_RETENTION_MS = 60 * 60_000;
/** Finished sessions are looked for at most this often, when a session is created. */
export const SWEEP_INTERVAL_MS = 60_000;

export interface SessionStoreOptions {
  now?: () => number;
  retentionMs?: number;
}

export class SessionStore {
  readonly #sessions = new Map<string, Session>();
  readonly #byOrder = new Map<string, Session>();
  readonly #now: () => number;
  readonly #retentionMs: number;
  #lastSweep: number;

  constructor(options: SessionStoreOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#retentionMs = options.retentionMs ?? SESSION_RETENTION_MS;
    this.#lastSweep = this.#now();
  }

  /**
   * Creates a session, or returns the order's open session when the amount is the same (BR-P03).
   * Any other session of the order (completed, expired, another amount) is a conflict, so an order
   * has at most one session and one provider_txn_id (A-04).
   */
  open(input: NewSession): OpenResult {
    if (this.#now() - this.#lastSweep >= SWEEP_INTERVAL_MS) this.sweep();
    const existing = this.#byOrder.get(input.orderId);
    if (existing !== undefined) {
      return this.state(existing) === 'open' && existing.amountVnd === input.amountVnd
        ? { kind: 'reused', session: existing }
        : { kind: 'conflict' };
    }
    const session: Session = {
      id: randomUUID(),
      ...input,
      createdAt: this.#now(),
      status: 'open',
      callback: 'none',
    };
    this.#sessions.set(session.id, session);
    this.#byOrder.set(session.orderId, session);
    return { kind: 'created', session };
  }

  get(id: string): Session | undefined {
    return this.#sessions.get(id);
  }

  state(session: Session): SessionState {
    return session.status === 'open' && this.#now() >= session.expiresAt
      ? 'expired'
      : session.status;
  }

  /**
   * Records the outcome once, while the session is open and unexpired (BR-P06):
   * provider_txn_id = "txn_" + 32 random hex characters, completed_at = now.
   */
  complete(session: Session, status: PaymentStatus): CompleteResult {
    const state = this.state(session);
    if (state === 'expired') return { kind: 'expired', session };
    if (state !== 'open') return { kind: 'already_completed', session };
    const providerTxnId = `txn_${randomBytes(16).toString('hex')}`;
    const completedAt = this.#now();
    session.status = status;
    session.providerTxnId = providerTxnId;
    session.completedAt = completedAt;
    return { kind: 'completed', session, providerTxnId, completedAt };
  }

  callbackScheduled(session: Session): void {
    session.callback = 'scheduled';
  }

  /** How the callback of a completed session ended; its retention counts from now. */
  callbackEnded(session: Session, end: CallbackEnd): void {
    session.callback = end;
    session.callbackEndedAt = this.#now();
  }

  get size(): number {
    return this.#sessions.size;
  }

  /** Forgets finished sessions whose retention is over (BR-P08). */
  sweep(): void {
    const now = this.#now();
    this.#lastSweep = now;
    for (const [id, session] of this.#sessions) {
      // A completed session whose callback is still being delivered has no end yet: keep it.
      const end = session.status === 'open' ? session.expiresAt : session.callbackEndedAt;
      if (end === undefined || now < Math.max(session.expiresAt, end) + this.#retentionMs) {
        continue;
      }
      this.#sessions.delete(id);
      if (this.#byOrder.get(session.orderId) === session) this.#byOrder.delete(session.orderId);
    }
  }
}
