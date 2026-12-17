// Payment sessions, kept in memory: a restart loses open sessions, like a gateway outage would.
import { randomUUID } from 'node:crypto';

export type SessionStatus = 'open' | 'succeeded' | 'failed';

export interface Session {
  id: string;
  orderId: string;
  amountVnd: number;
  /** Same-origin path the browser returns to after paying, e.g. /orders/<id>. */
  returnUrl: string;
  status: SessionStatus;
  createdAt: number;
  providerTxnId?: string;
}

export const SESSION_TTL_MS = 60 * 60_000;

export class SessionStore {
  readonly #sessions = new Map<string, Session>();
  readonly #ttlMs: number;
  readonly #now: () => number;

  constructor(ttlMs = SESSION_TTL_MS, now: () => number = Date.now) {
    this.#ttlMs = ttlMs;
    this.#now = now;
  }

  create(input: { orderId: string; amountVnd: number; returnUrl: string }): Session {
    this.#sweep();
    const session: Session = {
      id: randomUUID(),
      ...input,
      status: 'open',
      createdAt: this.#now(),
    };
    this.#sessions.set(session.id, session);
    return session;
  }

  /** The session, or undefined when it does not exist or has expired. */
  get(id: string): Session | undefined {
    const session = this.#sessions.get(id);
    return session !== undefined && !this.#expired(session) ? session : undefined;
  }

  get size(): number {
    return this.#sessions.size;
  }

  #expired(session: Session): boolean {
    return this.#now() - session.createdAt >= this.#ttlMs;
  }

  /** Maps keep insertion order, so expired sessions are at the front. */
  #sweep(): void {
    for (const [id, session] of this.#sessions) {
      if (!this.#expired(session)) break;
      this.#sessions.delete(id);
    }
  }
}
