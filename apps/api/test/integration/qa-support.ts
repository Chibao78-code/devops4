// Support for the QA suites (docs/qa/test-cases-sprint-1.md). The api itself comes from the dev's
// harness (./api.ts, startApi: wired like src/main.ts, rate limits, admin and jobs included), so
// there is one wiring to keep up to date; this file only adds a logger whose lines the test can read,
// so tests can check log events too, and helpers for the metric labels.
import { createLogger, type Logger } from '@flashmart/telemetry';
import { startApi, type StartOptions, type TestApi } from './api.ts';

export interface CapturedLogs {
  logger: Logger;
  /** Every line written so far, parsed. */
  lines(): Record<string, unknown>[];
  /** Every line written so far, as written. */
  text(): string;
}

export function captureLogs(): CapturedLogs {
  const written: string[] = [];
  const logger = createLogger({
    service: 'api',
    env: 'local',
    version: 'qa',
    destination: {
      write: (line: string) => {
        written.push(line);
      },
    },
  });
  return {
    logger,
    lines: () => written.map((line) => JSON.parse(line) as Record<string, unknown>),
    text: () => written.join(''),
  };
}

export interface QaApi extends TestApi {
  logs: CapturedLogs;
}

/**
 * startApi of ./api.ts with a captured logger. The rate limits are the production defaults of S1-08
 * section 2.1 (DEFAULT_RATE_LIMITS) unless `rateLimits` says otherwise.
 */
export async function startQaApi(options: Omit<StartOptions, 'logger'> = {}): Promise<QaApi> {
  const logs = captureLogs();
  const api = await startApi({ ...options, logger: logs.logger });
  return { ...api, logs };
}

const FORBIDDEN_LABEL_NAMES = new Set([
  'user_id',
  'customer_ref',
  'order_id',
  'request_id',
  'product_id',
  'session_id',
  'email',
  'phone',
  'url',
  'path',
  'error',
  'message',
  'ip',
  'client_ip',
  'username',
]);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const EMAIL = /[^\s@"]+@[^\s@"]+\.[a-z]{2,}/i;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * Problems with the labels of a Prometheus text exposition (architecture.md section 7.1): label names
 * that carry ids or free text, and values that look like an id, an e-mail, an IP address, a full URL
 * or a query string.
 */
export function labelProblems(exposition: string): string[] {
  const problems: string[] = [];
  for (const line of exposition.split('\n')) {
    if (line.startsWith('#') || !line.includes('{')) continue;
    const labels = line.slice(line.indexOf('{') + 1, line.lastIndexOf('}'));
    for (const [, name = '', value = ''] of labels.matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)) {
      if (FORBIDDEN_LABEL_NAMES.has(name)) problems.push(`label name ${name}: ${line}`);
      if (
        UUID.test(value) ||
        EMAIL.test(value) ||
        IPV4.test(value) ||
        value.includes('://') ||
        value.includes('?')
      ) {
        problems.push(`label value ${name}="${value}"`);
      }
    }
  }
  return problems;
}

/** Number of series (sample lines) of a metric family in a Prometheus text exposition. */
export function seriesCount(exposition: string, family: string): number {
  return exposition
    .split('\n')
    .filter((line) => line.startsWith(`${family}{`) || line.startsWith(`${family} `)).length;
}
