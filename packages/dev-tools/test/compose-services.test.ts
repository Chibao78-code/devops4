import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { COMPOSE_FILE } from '../src/repo-compose-env.ts';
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
