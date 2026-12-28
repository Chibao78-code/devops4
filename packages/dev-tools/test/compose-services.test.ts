import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { configFileEnv, interpolations } from '../src/compose-env.ts';
import {
  ALLOY_DOCKER_CONFIG,
  ALLOY_FILES_CONFIG,
  ALLOY_MODULES,
  COMPOSE_FILE,
  LOKI_CONFIG,
} from '../src/repo-compose-env.ts';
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

describe('Grafana Alloy (S3-02)', () => {
  const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
  const moduleText = read(`${ALLOY_MODULES}flashmart.alloy`);

  it('runs docker.alloy with the folder and the Docker socket mounted read-only', () => {
    const alloy = service('alloy');
    const command = alloy['command'];
    assert.ok(Array.isArray(command));
    assert.equal(command[0], 'run');
    assert.equal(command.at(-1), '/etc/alloy/docker.alloy');
    const volumes = alloy['volumes'];
    assert.ok(Array.isArray(volumes));
    assert.ok(volumes.includes('../../observability/alloy:/etc/alloy:ro'));
    assert.ok(volumes.includes('/var/run/docker.sock:/var/run/docker.sock:ro'));
    assert.equal(environment(alloy)['LOKI_URL'], 'http://loki:3100');
  });

  it('sends both collectors through the same module', () => {
    for (const path of [ALLOY_DOCKER_CONFIG, ALLOY_FILES_CONFIG]) {
      const text = read(path);
      assert.match(text, /file\.path_join\(module_path, "modules", "flashmart\.alloy"\)/, path);
      assert.match(text, /forward_to\s*=\s*\[flashmart\.logs\.default\.receiver\]/, path);
      assert.doesNotMatch(text, /loki\.write/, `${path} must not write to Loki itself`);
    }
  });

  it('keeps the labels env, service and container; ids are structured metadata', () => {
    const keep = /stage\.label_keep\s*\{\s*values\s*=\s*\[([^\]]*)\]/.exec(moduleText);
    assert.ok(keep?.[1] !== undefined);
    assert.deepEqual(
      keep[1].split(',').map((value) => value.trim().replace(/"/g, '')),
      ['env', 'service', 'container'],
    );
    const metadata = /stage\.structured_metadata\s*\{\s*values\s*=\s*\{([^}]*)\}/.exec(moduleText);
    assert.ok(metadata?.[1] !== undefined);
    assert.match(metadata[1], /request_id/);
    assert.match(metadata[1], /order_id/);
    assert.doesNotMatch(moduleText, /stage\.labels\s*\{/);
  });
});

describe('Docker log limits (S3-05)', () => {
  for (const file of [COMPOSE_FILE, 'deploy/compose/tools.yaml']) {
    it(`gives every service of ${file} a json-file log of at most 3 x 10 MB`, () => {
      const parsed = parseYamlSubset(readFileSync(new URL(file, root), 'utf8'));
      const all = isYamlMap(parsed) && isYamlMap(parsed['services']) ? parsed['services'] : {};
      assert.ok(Object.keys(all).length > 0);
      for (const [name, definition] of Object.entries(all)) {
        assert.ok(isYamlMap(definition), name);
        assert.deepEqual(
          definition['logging'],
          { driver: 'json-file', options: { 'max-size': '10m', 'max-file': '3' } },
          `${file}: ${name}`,
        );
      }
    });
  }
});

describe('Loki ingest limits (S3-08)', () => {
  const config = parseYamlSubset(readFileSync(new URL(LOKI_CONFIG, root), 'utf8'));
  const limits = isYamlMap(config) ? config['limits_config'] : undefined;

  it('caps the rate, the streams, the labels and the line size', () => {
    assert.ok(isYamlMap(limits));
    assert.equal(limits['ingestion_rate_mb'], '4');
    assert.equal(limits['per_stream_rate_limit'], '1MB');
    assert.equal(limits['max_global_streams_per_user'], '500');
    assert.equal(limits['max_line_size'], '256KB');
    assert.equal(limits['max_line_size_truncate'], 'true');
    assert.equal(limits['reject_old_samples_max_age'], limits['retention_period']);
    // The three labels of Alloy (label_keep) fit, with little room for more.
    const labelLimit = Number(limits['max_label_names_per_series']);
    assert.ok(labelLimit >= 3 && labelLimit <= 5, String(labelLimit));
  });
});

describe('tmpfs mounts written by the entrypoint of a non-root image (AUD-obs-03)', () => {
  // Docker mounts a tmpfs with root mode 1777 on the first start of a container only. On a restart
  // of the same container (host reboot, daemon restart, a crash with restart: unless-stopped) the
  // root of the new tmpfs is root 0755, so prom/alertmanager and prom/prometheus (user nobody,
  // 65534) can no longer write their files and stop in a loop. uid, gid and mode make every start
  // alike (and keep the secrets of Alertmanager readable by nobody else).
  const files = [
    COMPOSE_FILE,
    'deploy/compose/hosts/monitoring.yaml',
    'deploy/compose/hosts/staging.yaml',
  ];

  it('mounts every tmpfs for user nobody, mode 0700', () => {
    const entries: string[] = [];
    for (const file of files) {
      const text = readFileSync(new URL(file, root), 'utf8').replaceAll('\r\n', '\n');
      for (const match of text.matchAll(/^( *)tmpfs:\n((?:\1 {2}- .+\n)+)/gm)) {
        for (const line of (match[2] ?? '').trimEnd().split('\n')) {
          entries.push(`${file}: ${line.replace(/^\s*- /, '').trim()}`);
        }
      }
    }
    // Alertmanager's secrets (compose.yaml) and the CloudFront probe targets of Prometheus
    // (hosts/monitoring.yaml).
    assert.equal(entries.length, 2, entries.join('\n'));
    for (const entry of entries) assert.match(entry, /:uid=65534,gid=65534,mode=0700$/, entry);
  });
});

describe('the logs of the one-shot migrate container (AUD-obs-04)', () => {
  // Alloy finds containers by listing the running ones every refresh_interval. migrate and seed
  // finish in about 2 seconds, so the container (also the `run --rm migrate` of a deploy) was gone
  // before Alloy saw it, and db.migrated, db.seeded and db.migrate_failed never reached Loki.
  it('keeps the container up longer than the discovery refresh, with the exit code of the job', () => {
    const alloy = readFileSync(new URL(ALLOY_DOCKER_CONFIG, root), 'utf8');
    const refresh = /refresh_interval\s*=\s*"(\d+)s"/.exec(alloy);
    assert.ok(refresh, 'docker.alloy has a refresh_interval in seconds');
    const command = service('migrate')['command'];
    assert.ok(Array.isArray(command));
    // As Compose passes it: $$ in the file is one $.
    const last: unknown = command.at(-1);
    assert.equal(typeof last, 'string');
    const script = (last as string).replaceAll('$$', '$');
    const linger = /; status=\$\?; sleep (\d+); exit \$status$/.exec(script);
    assert.ok(linger, script);
    assert.ok(
      Number(linger[1]) > Number(refresh[1]),
      `sleep ${linger[1]} <= refresh ${refresh[1]}`,
    );
    assert.match(script, /^node src\/db\/migrate\.ts && node src\/db\/seed\.ts; /);
  });
});
