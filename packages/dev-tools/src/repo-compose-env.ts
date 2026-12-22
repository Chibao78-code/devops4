// The Compose environment check (compose-env.ts) wired to this repository: compose.yaml, .env.example,
// the Dockerfiles compose.yaml builds, the Caddyfile, the Grafana provisioning files, the zod schemas
// of the apps and the documented variables of the official images we configure. Shared by
// check-compose-env.ts (npm run check:compose-env) and the unit test, so both check the same thing.
// The schemas are imported, not parsed as text: a new variable in an app's config.ts is checked as
// soon as it is written.
import { readdirSync, readFileSync } from 'node:fs';
import { apiEnv } from '../../../apps/api/src/config.ts';
import { seedEnv } from '../../../apps/api/src/db/seed.ts';
import { freshnessEnv } from '../../../apps/freshness-exporter/src/config.ts';
import { paymentMockEnv } from '../../../apps/payment-mock/src/config.ts';
import { webEnv } from '../../../apps/web/src/server/config.ts';
import { workerEnv } from '../../../apps/worker/src/config.ts';
import {
  alloyEnv,
  caddyfileEnv,
  combinedEnv,
  composeEnvProblems,
  configFileEnv,
  dockerfileEnv,
  documentedEnv,
  envFileKeys,
  provisioningEnv,
  schemaEnv,
  type ComposeEnvInput,
  type EnvReader,
  type ServiceEnvRule,
} from './compose-env.ts';
import { isYamlMap, parseYamlSubset } from './yaml-subset.ts';

export const COMPOSE_FILE = 'deploy/compose/compose.yaml';
export const ENV_EXAMPLE = '.env.example';
export const CADDYFILE = 'deploy/caddy/Caddyfile';
export const GRAFANA_PROVISIONING = 'observability/grafana/provisioning/';
/** Mounted into the loki service, which loads it with -config.expand-env=true. */
export const LOKI_CONFIG = 'observability/loki/loki.yaml';
/** Mounted into the tempo service, which loads it with -config.expand-env=true (plan 13.1). */
export const TEMPO_CONFIG = 'observability/tempo/tempo.yaml';
/** The folder mounted into the alloy service, which runs docker.alloy and the modules it imports. */
export const ALLOY_DIR = 'observability/alloy/';
export const ALLOY_DOCKER_CONFIG = `${ALLOY_DIR}docker.alloy`;
export const ALLOY_FILES_CONFIG = `${ALLOY_DIR}files.alloy`;
export const ALLOY_MODULES = `${ALLOY_DIR}modules/`;

/** What reads the environment of each service built from this repository. */
export const APP_READERS: Readonly<Record<string, EnvReader>> = {
  // Runs node src/db/migrate.ts, then node src/db/seed.ts; seedEnv holds every variable of both.
  migrate: schemaEnv('apps/api/src/db/seed.ts (seedEnv)', seedEnv),
  api: schemaEnv('apps/api/src/config.ts (apiEnv)', apiEnv),
  worker: schemaEnv('apps/worker/src/config.ts (workerEnv)', workerEnv),
  'payment-mock': schemaEnv('apps/payment-mock/src/config.ts (paymentMockEnv)', paymentMockEnv),
  'freshness-exporter': schemaEnv(
    'apps/freshness-exporter/src/config.ts (freshnessEnv)',
    freshnessEnv,
  ),
  // The standalone server.js of Next.js also reads HOSTNAME and PORT
  // (node_modules/next/dist/build/utils.js); PORT is in webEnv already.
  web: schemaEnv('apps/web/src/server/config.ts (webEnv) and Next.js', webEnv, ['HOSTNAME']),
};

/** Official images whose variables their own documentation describes. */
export const THIRD_PARTY_SERVICES = ['postgres', 'redis', 'mailpit'];

/**
 * Grafana settings compose.yaml may set, `GF_<SECTION>_<KEY>`: each is a key of conf/defaults.ini of
 * the pinned Grafana (13.3.3, checked on 22/12/2026). Add a setting here before compose.yaml sets it.
 */
export const GRAFANA_SETTINGS = [
  'GF_SECURITY_ADMIN_USER',
  'GF_SECURITY_ADMIN_PASSWORD',
  'GF_AUTH_ANONYMOUS_ENABLED',
  'GF_USERS_ALLOW_SIGN_UP',
  'GF_ANALYTICS_REPORTING_ENABLED',
  'GF_ANALYTICS_CHECK_FOR_UPDATES',
  'GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES',
  'GF_NEWS_NEWS_FEED_ENABLED',
];

/**
 * Official images of the observability profile that read no file of ours, by service: what the pinned
 * version documents (docs/versions.md) and compose.yaml may set. A variable compose.yaml sets that is
 * not listed is reported, so a typo cannot pass; add a documented one here before using it.
 */
export const IMAGE_READERS: Readonly<Record<string, EnvReader>> = {
  // Configured by flags and prometheus.yml; Prometheus reads no variable.
  prometheus: documentedEnv('prom/prometheus v3.17.0 (flags and prometheus.yml only)', []),
  'node-exporter': documentedEnv('prom/node-exporter v1.13.1 (flags only)', []),
  // Flags and observability/blackbox/blackbox.yml only (plan S4-08).
  blackbox: documentedEnv('prom/blackbox-exporter v0.30.0 (flags and blackbox.yml only)', []),
  cadvisor: documentedEnv('cAdvisor v0.61.1 (flags only)', []),
  // README and --help of 0.21.1. This setup uses the URI, user and password form of the data source.
  'postgres-exporter': documentedEnv(
    'postgres_exporter v0.21.1 (README, --help)',
    [
      'DATA_SOURCE_NAME',
      'DATA_SOURCE_URI_FILE',
      'DATA_SOURCE_USER_FILE',
      'DATA_SOURCE_PASS_FILE',
      'PG_EXPORTER_DISABLE_DEFAULT_METRICS',
      'PG_EXPORTER_METRIC_PREFIX',
    ],
    ['DATA_SOURCE_URI', 'DATA_SOURCE_USER', 'DATA_SOURCE_PASS'],
  ),
  // README of v1.100.0. Its default address, localhost:6379, is never Redis inside a container.
  'redis-exporter': documentedEnv(
    'redis_exporter v1.100.0 (README)',
    ['REDIS_USER', 'REDIS_PASSWORD', 'REDIS_PASSWORD_FILE'],
    ['REDIS_ADDR'],
  ),
  // k6 options of the pinned version (K6_*, docs of the prometheus-rw output) and the __ENV of
  // loadtest/synthetic-checkout.js, lib/flashmart.js and synthetic-runner.sh (plan S4-11).
  'synthetic-checkout': documentedEnv(
    'grafana/k6 2.4.0 (K6_* options) and loadtest/synthetic-checkout.js, synthetic-runner.sh',
    [
      'APP_ENV',
      'WEB_PAGES',
      'K6_PROMETHEUS_RW_TREND_STATS',
      'K6_PROMETHEUS_RW_PUSH_INTERVAL',
      'SYNTHETIC_INTERVAL_SECONDS',
      'SYNTHETIC_SCRIPT',
    ],
    ['BASE_URL', 'K6_PROMETHEUS_RW_SERVER_URL'],
  ),
  // Alertmanager reads no variable (flags and alertmanager.yml). The entrypoint of compose.yaml
  // writes these three to the secret files alertmanager.yml names (bot_token_file, chat_id_file,
  // url_file). When one is empty it starts with alertmanager.null.yml locally (D71) and stops when
  // APP_ENV is not local (D73), so staging and monitoring never run without alert channels.
  alertmanager: documentedEnv(
    'prom/alertmanager v0.35.1 and the entrypoint in compose.yaml (secret files of alertmanager.yml)',
    ['APP_ENV'],
    ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'HEALTHCHECKS_PING_URL'],
  ),
};

/** The text of every Grafana provisioning file (YAML), in path order. */
function provisioningTexts(root: URL): string[] {
  const dir = new URL(GRAFANA_PROVISIONING, root);
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((path) => /\.ya?ml$/.test(path))
    .sort()
    .map((path) => readFileSync(new URL(path.replace(/\\/g, '/'), dir), 'utf8'));
}

/**
 * Grafana: its settings, plus the variables of the provisioning files mounted into it. The entrypoint
 * in compose.yaml stops when GF_SECURITY_ADMIN_PASSWORD is empty (Grafana would start as admin/admin).
 */
export function grafanaReader(root: URL): EnvReader {
  return combinedEnv(`Grafana 13.3.3 settings (conf/defaults.ini) and ${GRAFANA_PROVISIONING}`, [
    documentedEnv('settings', GRAFANA_SETTINGS, ['GF_SECURITY_ADMIN_PASSWORD']),
    provisioningEnv('provisioning', provisioningTexts(root)),
  ]);
}

/** Alloy in Compose: docker.alloy and every module, in path order (files.alloy runs on a host). */
export function alloyReader(root: URL): EnvReader {
  const modules = new URL(ALLOY_MODULES, root);
  const texts = [
    readFileSync(new URL(ALLOY_DOCKER_CONFIG, root), 'utf8'),
    ...readdirSync(modules)
      .filter((path) => path.endsWith('.alloy'))
      .sort()
      .map((path) => readFileSync(new URL(path, modules), 'utf8')),
  ];
  return alloyEnv(`${ALLOY_DOCKER_CONFIG} and ${ALLOY_MODULES}`, texts);
}

/** Interpolated from the shell or CI, never from .env (compose.yaml header, README). */
export const SHELL_ONLY_VARIABLES = ['VERSION', 'GIT_SHA'];

/** The services whose image is the official Caddy image, configured by the Caddyfile. */
const CADDY_SERVICES = ['caddy', 'caddy-dev'];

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
  const caddyReader = caddyfileEnv(CADDYFILE, read(CADDYFILE));
  for (const service of CADDY_SERVICES) rules.push({ service, reader: caddyReader });
  rules.push({ service: 'grafana', reader: grafanaReader(root) });
  rules.push({ service: 'loki', reader: configFileEnv(LOKI_CONFIG, read(LOKI_CONFIG)) });
  rules.push({ service: 'tempo', reader: configFileEnv(TEMPO_CONFIG, read(TEMPO_CONFIG)) });
  rules.push({ service: 'alloy', reader: alloyReader(root) });
  for (const [service, reader] of Object.entries(IMAGE_READERS)) {
    rules.push({ service, reader });
  }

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
