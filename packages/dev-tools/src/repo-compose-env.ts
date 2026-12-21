// The Compose environment check (compose-env.ts) wired to this repository: compose.yaml, .env.example,
// the Dockerfiles compose.yaml builds, the Caddyfile and the zod schemas of the apps. Shared by
// check-compose-env.ts (npm run check:compose-env) and the unit test, so both check the same thing.
// The schemas are imported, not parsed as text: a new variable in an app's config.ts is checked as
// soon as it is written.
import { readFileSync } from 'node:fs';
import { apiEnv } from '../../../apps/api/src/config.ts';
import { seedEnv } from '../../../apps/api/src/db/seed.ts';
import { paymentMockEnv } from '../../../apps/payment-mock/src/config.ts';
import { webEnv } from '../../../apps/web/src/server/config.ts';
import { workerEnv } from '../../../apps/worker/src/config.ts';
import {
  caddyfileEnv,
  composeEnvProblems,
  dockerfileEnv,
  envFileKeys,
  schemaEnv,
  type ComposeEnvInput,
  type EnvReader,
  type ServiceEnvRule,
} from './compose-env.ts';
import { isYamlMap, parseYamlSubset } from './yaml-subset.ts';

export const COMPOSE_FILE = 'deploy/compose/compose.yaml';
export const ENV_EXAMPLE = '.env.example';
export const CADDYFILE = 'deploy/caddy/Caddyfile';

/** What reads the environment of each service built from this repository. */
export const APP_READERS: Readonly<Record<string, EnvReader>> = {
  // Runs node src/db/migrate.ts, then node src/db/seed.ts; seedEnv holds every variable of both.
  migrate: schemaEnv('apps/api/src/db/seed.ts (seedEnv)', seedEnv),
  api: schemaEnv('apps/api/src/config.ts (apiEnv)', apiEnv),
  worker: schemaEnv('apps/worker/src/config.ts (workerEnv)', workerEnv),
  'payment-mock': schemaEnv('apps/payment-mock/src/config.ts (paymentMockEnv)', paymentMockEnv),
  // The standalone server.js of Next.js also reads HOSTNAME and PORT
  // (node_modules/next/dist/build/utils.js); PORT is in webEnv already.
  web: schemaEnv('apps/web/src/server/config.ts (webEnv) and Next.js', webEnv, ['HOSTNAME']),
};

/** Official images whose variables their own documentation describes. */
export const THIRD_PARTY_SERVICES = ['postgres', 'redis', 'mailpit'];

/** Interpolated from the shell or CI, never from .env (compose.yaml header, README). */
export const SHELL_ONLY_VARIABLES = ['VERSION', 'GIT_SHA'];

/** The service whose image is the official Caddy image, configured by the Caddyfile. */
const CADDY_SERVICE = 'caddy';

/** The check's input for this repository. `composeText` replaces compose.yaml in tests. */
export function repoComposeEnvInput(root: URL, composeText?: string): ComposeEnvInput {
  const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
  const compose = parseYamlSubset(composeText ?? read(COMPOSE_FILE));
  const services = isYamlMap(compose) ? compose['services'] : undefined;
  const composeDir = new URL('deploy/compose/', root);

  const rules: ServiceEnvRule[] = Object.entries(APP_READERS).map(([service, reader]) => {
    const definition = isYamlMap(services) ? services[service] : undefined;
    const build = isYamlMap(definition) ? definition['build'] : undefined;
    if (!isYamlMap(build) || typeof build['dockerfile'] !== 'string') {
      return { service, reader };
    }
    // `dockerfile` is relative to `context`, which is relative to the compose file.
    const contextPath = typeof build['context'] === 'string' ? build['context'] : '.';
    const context = new URL(contextPath.replace(/\/?$/, '/'), composeDir);
    const dockerfile = readFileSync(new URL(build['dockerfile'], context), 'utf8');
    return { service, reader, imageEnv: dockerfileEnv(dockerfile) };
  });
  rules.push({ service: CADDY_SERVICE, reader: caddyfileEnv(CADDYFILE, read(CADDYFILE)) });

  return {
    compose,
    documented: envFileKeys(read(ENV_EXAMPLE)),
    rules,
    thirdParty: THIRD_PARTY_SERVICES,
    shellOnly: SHELL_ONLY_VARIABLES,
  };
}

export function repoComposeEnvProblems(root: URL, composeText?: string): string[] {
  return composeEnvProblems(repoComposeEnvInput(root, composeText));
}
