// Crash reporting: an uncaught error is written as one JSON log line before the process exits,
// so the reason shows up in Loki next to the ContainerRestarted alert.
import type { Logger } from './logger.ts';

export function exitOnFatalErrors(
  logger: Logger,
  exit: (code: number) => void = (code) => process.exit(code),
): void {
  process.on('uncaughtException', (err) => {
    logger.fatal({ event: 'process.crashed', err }, 'uncaught exception');
    exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    logger.fatal({ event: 'process.crashed', err: reason }, 'unhandled promise rejection');
    exit(1);
  });
}
