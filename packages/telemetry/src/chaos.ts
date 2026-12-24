// Fault-injection switches for game days (architecture.md section 8).
// They work only when CHAOS_ENABLED=true and APP_ENV is not production, and change only through the
// token-protected /internal/chaos endpoint on the internal port. Every change is logged as
// `chaos.toggled` and shown by `flashmart_chaos_fault_enabled`.
import { timingSafeEqual } from 'node:crypto';
import type { Logger } from './logger.ts';
import type { Metrics } from './metrics.ts';

export interface FaultDefinition {
  description: string;
  /** Value while the fault is off. */
  off: number;
  min: number;
  max: number;
}

export interface ChaosOptions {
  faults: Record<string, FaultDefinition>;
  appEnv: string;
  chaosEnabled: boolean;
  token: string | undefined;
  metrics: Metrics;
  logger: Logger;
  /**
   * Values set at start, e.g. by a game day image built with CHAOS_VARIANT. Applied (and logged as
   * `chaos.toggled`) only when chaos is enabled; an invalid value stops the service.
   */
  initial?: Record<string, number>;
}

export type ChaosUpdate =
  { ok: true; values: Record<string, number> } | { ok: false; problems: string[] };

export const MIN_CHAOS_TOKEN_LENGTH = 16;

export class Chaos {
  /** False in production or when CHAOS_ENABLED is not true: every fault stays off. */
  readonly enabled: boolean;
  readonly #token: string;
  readonly #faults: Record<string, FaultDefinition>;
  readonly #values = new Map<string, number>();
  readonly #metrics: Metrics;
  readonly #logger: Logger;

  constructor(options: ChaosOptions) {
    this.enabled = options.chaosEnabled && options.appEnv !== 'production';
    this.#token = options.token ?? '';
    if (this.enabled && this.#token.length < MIN_CHAOS_TOKEN_LENGTH) {
      throw new Error(
        `CHAOS_ENABLED=true needs CHAOS_TOKEN with at least ${MIN_CHAOS_TOKEN_LENGTH} characters`,
      );
    }
    this.#faults = options.faults;
    this.#metrics = options.metrics;
    this.#logger = options.logger;
    for (const [name, fault] of Object.entries(this.#faults)) {
      this.#values.set(name, fault.off);
      this.#metrics.chaosFaultEnabled.set({ fault: name }, 0);
    }
    if (this.enabled && options.initial !== undefined) {
      const result = this.update(options.initial);
      if (!result.ok) {
        throw new Error(`invalid initial chaos faults: ${result.problems.join('; ')}`);
      }
    }
  }

  /** Current value of a fault, or its `off` value when chaos is disabled. */
  value(name: string): number {
    const fault = this.#fault(name);
    if (fault === undefined) {
      throw new Error(`unknown chaos fault "${name}"`);
    }
    return this.enabled ? (this.#values.get(name) ?? fault.off) : fault.off;
  }

  /** True when chaos is enabled and `token` is the configured chaos token. */
  authorize(token: string | undefined): boolean {
    return this.enabled && token !== undefined && constantTimeEqual(token, this.#token);
  }

  snapshot(): Record<string, FaultDefinition & { value: number }> {
    return Object.fromEntries(
      Object.entries(this.#faults).map(([name, fault]) => [
        name,
        { ...fault, value: this.value(name) },
      ]),
    );
  }

  /** Applies all changes or none of them. */
  update(changes: Record<string, unknown>): ChaosUpdate {
    if (!this.enabled) {
      return { ok: false, problems: ['chaos is disabled'] };
    }
    const problems: string[] = [];
    const accepted: [string, FaultDefinition, number][] = [];
    for (const [name, value] of Object.entries(changes)) {
      const fault = this.#fault(name);
      if (fault === undefined) {
        problems.push(`unknown fault "${name}"`);
      } else if (typeof value !== 'number' || !Number.isFinite(value)) {
        problems.push(`${name}: expected a number`);
      } else if (value < fault.min || value > fault.max) {
        problems.push(`${name}: must be between ${fault.min} and ${fault.max}`);
      } else {
        accepted.push([name, fault, value]);
      }
    }
    if (problems.length > 0) {
      return { ok: false, problems };
    }
    for (const [name, fault, value] of accepted) {
      const previous = this.#values.get(name) ?? fault.off;
      this.#values.set(name, value);
      this.#metrics.chaosFaultEnabled.set({ fault: name }, value === fault.off ? 0 : 1);
      this.#logger.warn({ event: 'chaos.toggled', fault: name, previous, value }, 'chaos.toggled');
    }
    return { ok: true, values: Object.fromEntries(this.#values) };
  }

  /** Own keys only: constructor or __proto__ from a request body is no fault (AUD-backend-02). */
  #fault(name: string): FaultDefinition | undefined {
    return Object.hasOwn(this.#faults, name) ? this.#faults[name] : undefined;
  }

  /** Switches every fault off. */
  reset(): ChaosUpdate {
    return this.update(
      Object.fromEntries(Object.entries(this.#faults).map(([name, fault]) => [name, fault.off])),
    );
  }
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  // timingSafeEqual needs equal lengths; comparing a buffer with itself keeps the timing similar.
  return left.length === right.length ? timingSafeEqual(left, right) : !timingSafeEqual(left, left);
}
