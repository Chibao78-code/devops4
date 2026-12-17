// Liveness and readiness (architecture.md section 7.5).
//   /healthz  the process answers
//   /readyz   every dependency check passed within the timeout and the service is not shutting down

export type HealthCheck = () => Promise<unknown>;

export interface ReadinessReport {
  ready: boolean;
  shuttingDown: boolean;
  /** `ok`, `timeout` or `error: <message>` per check. */
  checks: Record<string, string>;
}

export const READINESS_TIMEOUT_MS = 500;

export class Health {
  readonly #checks = new Map<string, HealthCheck>();
  readonly #timeoutMs: number;
  #shuttingDown = false;

  constructor(checks: Record<string, HealthCheck> = {}, timeoutMs = READINESS_TIMEOUT_MS) {
    for (const [name, check] of Object.entries(checks)) {
      this.#checks.set(name, check);
    }
    this.#timeoutMs = timeoutMs;
  }

  addCheck(name: string, check: HealthCheck): void {
    this.#checks.set(name, check);
  }

  /** From now on /readyz answers 503, so traffic moves away before the process stops. */
  startShutdown(): void {
    this.#shuttingDown = true;
  }

  get shuttingDown(): boolean {
    return this.#shuttingDown;
  }

  async readiness(): Promise<ReadinessReport> {
    if (this.#shuttingDown) {
      return { ready: false, shuttingDown: true, checks: {} };
    }
    const entries = await Promise.all(
      [...this.#checks].map(
        async ([name, check]) => [name, await runCheck(check, this.#timeoutMs)] as const,
      ),
    );
    return {
      ready: entries.every(([, result]) => result === 'ok'),
      shuttingDown: false,
      checks: Object.fromEntries(entries),
    };
  }
}

async function runCheck(check: HealthCheck, timeoutMs: number): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  try {
    return await Promise.race([
      Promise.resolve()
        .then(check)
        .then(
          () => 'ok',
          (err: unknown) => `error: ${err instanceof Error ? err.message : String(err)}`,
        ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
