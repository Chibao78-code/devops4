import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { configFileEnv, interpolations } from '../src/compose-env.ts';
import { COMPOSE_FILE, LOKI_CONFIG } from '../src/repo-compose-env.ts';
import { isYamlMap, parseYamlSubset, type YamlMap } from '../src/yaml-subset.ts';

const root = new URL('../../../', import.meta.url);
const compose = parseYamlSubset(readFileSync(new URL(COMPOSE_FILE, root), 'utf8'));
const services = isYamlMap(compose) && isYamlMap(compose['services']) ? compose['services'] : {};

function service(name: string): YamlMap {
  const definition = services[name];
  assert.ok(isYamlMap(definition), `compose.yaml has no service ${name}`);
  return definition;
}

function environment(definition: YamlMap): YamlMap {
  const env = definition['environment'];
  assert.ok(isYamlMap(env));
  return env;
}

describe('the gateway of the dev mode (architecture.md section 13, D39)', () => {
  it('runs the caddy service of the app profile, in profile dev', () => {
    const caddy = service('caddy');
    const dev = service('caddy-dev');
    for (const key of [
      'image',
      'user',
      'command',
      'volumes',
      'ports',
      'healthcheck',
      'logging',
      'restart',
      'stop_grace_period',
      'deploy',
    ]) {
      assert.deepEqual(dev[key], caddy[key], key);
    }
    assert.deepEqual(dev['profiles'], ['dev']);
    // The apps run on the host: nothing in Compose to wait for, no app network address to hold.
    assert.equal(dev['depends_on'], undefined);
    assert.equal(dev['networks'], undefined);
  });

  it('sends every route to the app ports on the host, the rest as the caddy service', () => {
    const caddyEnv = environment(service('caddy'));
    const devEnv = environment(service('caddy-dev'));
    assert.deepEqual(Object.keys(devEnv).sort(), Object.keys(caddyEnv).sort());
    const upstreams = {
      API_UPSTREAM: 'host.docker.internal:4000',
      PAYMENT_UPSTREAM: 'host.docker.internal:4002',
      WEB_UPSTREAM: 'host.docker.internal:3000',
    };
    for (const [key, value] of Object.entries(devEnv)) {
      assert.equal(value, upstreams[key as keyof typeof upstreams] ?? caddyEnv[key], key);
    }
  });
});

describe('Loki (S3-01)', () => {
  const lokiText = readFileSync(new URL(LOKI_CONFIG, root), 'utf8');

  it('expands the placeholders of loki.yaml, whose data directory defaults to its volume', () => {
    const loki = service('loki');
    const command = loki['command'];
    assert.ok(Array.isArray(command));
    assert.ok(command.includes('-config.file=/etc/loki/loki.yaml'));
    // Without this flag Loki would take "${LOKI_DATA_DIR:-/loki}" as a folder name.
    assert.ok(configFileEnv(LOKI_CONFIG, lokiText).reads.length > 0);
    assert.ok(command.includes('-config.expand-env=true'));
    const defaults = new Set(
      lokiText
        .split('\n')
        .flatMap((line) => interpolations(line).found)
        .filter((part) => part.name === 'LOKI_DATA_DIR')
        .map((part) => part.argument),
    );
    assert.deepEqual([...defaults], ['/loki']);
    assert.ok(loki['volumes'] instanceof Array && loki['volumes'].includes('loki-data:/loki'));
  });

  it('keeps logs 7 days and adds no label of its own', () => {
    const config = parseYamlSubset(lokiText);
    assert.ok(isYamlMap(config));
    const limits = config['limits_config'];
    const compactor = config['compactor'];
    assert.ok(isYamlMap(limits) && isYamlMap(compactor));
    assert.equal(compactor['retention_enabled'], 'true');
    assert.equal(limits['retention_period'], '168h');
    assert.deepEqual(limits['discover_service_name'], []);
  });
});
