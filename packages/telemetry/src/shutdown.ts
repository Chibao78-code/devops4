// Graceful shutdown (architecture.md section 7.6):
// SIGTERM -> /readyz answers 503 -> stop accepting connections -> wait for running requests (at most
// 20 s) -> close BullMQ workers, Redis and the PostgreSQL pool -> exit with code 0.
// Compose gives each container 30 s (stop_grace_period) before it sends SIGKILL.
import type { Server } from 'node:http';
import type { Health } from './health.ts';
import type { Logger } from './logger.ts';
import { shutdownTracing } from './tracing.ts';

export const DRAIN_TIMEOUT_MS = 20_000;

export interface ShutdownOptions {
  logger: Logger;
  health: Health;
  drainTimeoutMs?: number;
  /** Replaced in tests. */
  exit?: (code: number) => void;
}

type Cleanup = () => unknown;

export class GracefulShutdown {
  readonly #logger: Logger;
  readonly #health: Health;
  readonly #drainTimeoutMs: number;
  readonly #exit: (code: number) => void;
  readonly #servers: Server[] = [];
  readonly #cleanups: { name: string; fn: Cleanup }[] = [];
  #running: Promise<void> | undefined;

  constructor(options: ShutdownOptions) {
    this.#logger = options.logger;
    this.#health = options.health;
    this.#drainTimeoutMs = options.drainTimeoutMs ?? DRAIN_TIMEOUT_MS;
    this.#exit = options.exit ?? ((code) => process.exit(code));
  }

  /** A server whose running requests are drained before cleanups start. */
  addServer(server: Server): void {
    this.#servers.push(server);
  }

  /** Runs after the servers have drained, in registration order. */
  onCleanup(name: string, fn: Cleanup): void {
    this.#cleanups.push({ name, fn });
  }

  listen(signals: NodeJS.Signals[] = ['SIGTERM', 'SIGINT']): void {
    for (const signal of signals) {
      process.once(signal, () => void this.run(signal));
    }
  }

  /** Starts the shutdown once; later calls return the same promise. */
  run(reason: string): Promise<void> {
    this.#running ??= this.#shutdown(reason);
    return this.#running;
  }

  async #shutdown(reason: string): Promise<void> {
    const started = Date.now();
    this.#logger.info({ event: 'shutdown.started', reason }, 'shutdown started');
    this.#health.startShutdown();

    const drained = await Promise.all(this.#servers.map((server) => this.#drain(server)));
    if (drained.includes(false)) {
      this.#logger.warn(
        { event: 'shutdown.drain_timeout', timeout_ms: this.#drainTimeoutMs },
        'requests still running after the drain timeout, closing their connections',
      );
    }

    let exitCode = 0;
    for (const { name, fn } of this.#cleanups) {
      try {
        await fn();
      } catch (err) {
        exitCode = 1;
        this.#logger.error(
          { event: 'shutdown.cleanup_failed', cleanup: name, err },
          'cleanup failed',
        );
      }
    }

    this.#logger.info(
      { event: 'shutdown.completed', duration_ms: Date.now() - started, exit_code: exitCode },
      'shutdown completed',
    );
    // Spans still batched (tracing on only, plan 13.1); a no-op otherwise.
    await shutdownTracing();
    this.#exit(exitCode);
  }

  /** Resolves true when every connection ended in time, false when they had to be cut. */
  #drain(server: Server): Promise<boolean> {
    if (!server.listening) {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      // Keep-alive connections become idle after their last response; close them as soon as they do.
      const idleSweep = setInterval(() => server.closeIdleConnections(), 100);
      const deadline = setTimeout(() => {
        server.closeAllConnections();
        finish(false);
      }, this.#drainTimeoutMs);
      const finish = (inTime: boolean): void => {
        clearInterval(idleSweep);
        clearTimeout(deadline);
        resolve(inTime);
      };
      server.close(() => finish(true));
      server.closeIdleConnections();
    });
  }
}
