// Service configuration from environment variables, validated with zod (plan S1-01).
// A service with a wrong variable stops at startup with the list of problems, instead of running half-configured.
import { z } from 'zod';
import { createLogger } from './logger.ts';

/** Variables every service reads. A service adds its own with `baseEnv.extend({ ... })`. */
export const baseEnv = z.object({
  APP_ENV: z.enum(['local', 'staging', 'production']).default('local'),
  /** Set at image build time (architecture.md section 7.7). */
  VERSION: z.string().min(1).default('0.0.0-dev'),
  GIT_SHA: z.string().min(1).default('unknown'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Interface the app port and the internal port listen on. Containers set 0.0.0.0. */
  BIND_HOST: z.string().min(1).default('127.0.0.1'),
  CHAOS_ENABLED: z.stringbool().default(false),
  CHAOS_TOKEN: z.string().optional(),
});

export type BaseConfig = z.output<typeof baseEnv>;

/**
 * Tracing (plan 13.1), for the services that start it (api, worker, payment-mock). register-tracing.ts
 * reads it from process.env before the app loads; the schema rejects a malformed URL at start and
 * lets check:compose-env know who reads it. Unset or empty: tracing is off.
 */
export const tracingEnv = {
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
};

export class ConfigError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`Invalid configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/**
 * Parses `env` with `schema`. An empty value counts as unset, so `KEY=` in .env falls back to the default.
 * Problems name the variable but never print its value, because values may be secrets.
 */
export function loadConfig<T extends z.ZodType>(
  schema: T,
  env: Record<string, string | undefined> = process.env,
): z.output<T> {
  const present = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value !== undefined && value !== ''),
  );
  const result = schema.safeParse(present);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    );
  }
  return result.data;
}

/**
 * Entry-point variant of `loadConfig`: on invalid configuration it writes one `config.invalid` log
 * line (variable names only) and exits with code 1, so a misconfigured container fails at once.
 */
export function loadConfigOrExit<T extends z.ZodType>(
  schema: T,
  service: string,
  env: Record<string, string | undefined> = process.env,
  exit: (code: number) => never = (code) => process.exit(code),
): z.output<T> {
  try {
    return loadConfig(schema, env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    createLogger({
      service,
      env: env['APP_ENV'] ?? 'local',
      version: env['VERSION'] ?? '0.0.0-dev',
    }).fatal({ event: 'config.invalid', problems: err.problems }, 'invalid configuration');
    return exit(1);
  }
}
