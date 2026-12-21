// What the jobs of .github/workflows/ci.yml must provide, read from the workflow itself: CI only runs
// on GitHub, so a missing service or variable would otherwise show up only on a pull request.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { isYamlMap, parseYamlSubset, type YamlMap, type YamlValue } from '../src/yaml-subset.ts';

const root = new URL('../../../', import.meta.url);
const repoFile = (path: string) => readFileSync(new URL(path, root), 'utf8');

function map(value: YamlValue | undefined, what: string): YamlMap {
  assert.ok(isYamlMap(value), `${what} is not a mapping`);
  return value;
}

/** A scalar of the workflow, or '' when there is none. */
const text = (value: YamlValue | undefined): string => (typeof value === 'string' ? value : '');

const workflow = map(parseYamlSubset(repoFile('.github/workflows/ci.yml')), 'ci.yml');
const jobs = map(workflow['jobs'], 'jobs');

/**
 * The TEST_* and POSTGRES_* variables that the integration tests of every workspace read
 * (`process.env['NAME']`): the addresses and credentials of the services they need.
 */
function integrationVariables(): string[] {
  const names = new Set<string>();
  for (const group of ['apps', 'packages']) {
    for (const workspace of readdirSync(new URL(`${group}/`, root))) {
      const dir = new URL(`${group}/${workspace}/test/integration/`, root);
      let files: string[];
      try {
        files = readdirSync(dir, { recursive: true, encoding: 'utf8' });
      } catch {
        continue;
      }
      for (const file of files.filter((name) => name.endsWith('.ts'))) {
        const text = readFileSync(new URL(file.replaceAll('\\', '/'), dir), 'utf8');
        for (const match of text.matchAll(/process\.env(?:\[['"]|\.)([A-Z0-9_]+)/g)) {
          if (/^(TEST_|POSTGRES_)/.test(match[1] as string)) names.add(match[1] as string);
        }
      }
    }
  }
  return [...names].sort();
}

describe('the integration job of ci.yml (S1-13, TL decision D23)', () => {
  const job = map(jobs['integration'], 'jobs.integration');
  const env = map(job['env'], 'jobs.integration.env');
  const services = map(job['services'], 'jobs.integration.services');

  it('sets every variable the integration tests read for their services (BUG-005)', () => {
    const read = integrationVariables();
    assert.ok(read.includes('TEST_SMTP_PORT'), 'the worker tests read TEST_SMTP_PORT');
    assert.deepEqual(
      read.filter((name) => env[name] === undefined),
      [],
    );
  });

  it('runs the Mailpit image of compose.yaml with a health check, where the variables point (BUG-005)', () => {
    const composeImage = /image:\s*(axllent\/mailpit:\S+)/.exec(
      repoFile('deploy/compose/compose.yaml'),
    )?.[1];
    const mailpit = Object.values(services)
      .filter(isYamlMap)
      .find((service) => text(service['image']).startsWith('axllent/mailpit:'));
    assert.ok(mailpit, 'a Mailpit service container');
    assert.equal(mailpit['image'], composeImage);
    assert.match(text(mailpit['options']), /--health-cmd/);
    const ports = mailpit['ports'];
    assert.ok(Array.isArray(ports));
    assert.equal(env['TEST_SMTP_HOST'], '127.0.0.1');
    assert.ok(ports.includes(`${text(env['TEST_SMTP_PORT'])}:1025`), 'SMTP port');
    const api = new URL(text(env['TEST_MAILPIT_URL']));
    assert.equal(api.hostname, '127.0.0.1');
    assert.ok(ports.includes(`${api.port}:8025`), 'Mailpit API port');
  });
});

/** The steps of a job, as mappings. */
function steps(job: YamlMap): YamlMap[] {
  const list = job['steps'];
  assert.ok(Array.isArray(list), 'steps');
  return list.filter(isYamlMap);
}

describe('every job of ci.yml', () => {
  it('pins each action to a commit SHA and uploads nothing', () => {
    for (const [name, job] of Object.entries(jobs)) {
      for (const step of steps(map(job, name))) {
        const uses = text(step['uses']);
        if (uses === '') continue;
        assert.match(uses, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, `${name}: ${uses}`);
        assert.ok(!uses.startsWith('actions/upload-artifact@'), `${name} uploads an artifact`);
      }
    }
  });
});

describe('the images job of ci.yml (S1-11)', () => {
  it('builds the Dockerfile of every app, web included, with no condition', () => {
    const job = map(jobs['images'], 'jobs.images');
    const script = steps(job)
      .map((step) => text(step['run']))
      .join('\n');
    const apps = readdirSync(new URL('apps/', root)).filter((app) =>
      readdirSync(new URL(`apps/${app}/`, root)).includes('Dockerfile'),
    );
    assert.ok(apps.includes('web'));
    for (const app of apps) {
      assert.match(script, new RegExp(`^\\s*build ${app}$`, 'm'), `apps/${app}/Dockerfile`);
    }
    assert.doesNotMatch(script, /if \[ -f apps\//, 'no build is skipped when a file is missing');
  });
});

describe('the stack job of ci.yml (S1-11)', () => {
  const job = map(jobs['stack'], 'jobs.stack');
  const all = steps(job);
  const scripts = all.map((step) => text(step['run'])).join('\n');

  it('runs on pull requests only, with read-only permissions and a time limit', () => {
    assert.equal(job['if'], "github.event_name == 'pull_request'");
    assert.deepEqual(job['permissions'], { contents: 'read' });
    assert.ok(Number(text(job['timeout-minutes'])) > 0);
    assert.equal(map(job['env'], 'env')['COMPOSE_PROFILES'], 'app');
  });

  it('starts the stack from a throwaway env file, never prints a secret and never deletes volumes', () => {
    const secrets = all.find((step) => text(step['run']).includes('openssl rand'));
    assert.ok(secrets, 'a step makes the secrets');
    const script = text(secrets['run']);
    // Every app secret of compose.yaml, at the length the apps require (64 hex characters).
    for (const name of [
      'POSTGRES_PASSWORD',
      'PAYMENT_HMAC_SECRET',
      'JWT_SECRET',
      'REVALIDATE_TOKEN',
    ]) {
      assert.match(script, new RegExp(`\\b${name}\\b`), name);
    }
    assert.match(script, /openssl rand -hex 32/);
    assert.match(script, /::add-mask::\$value/);
    assert.match(script, /umask 077/);
    assert.doesNotMatch(scripts, /set -x|echo "\$value"|cat "\$env_file"/);
    assert.match(scripts, /up --build --detach --wait/);
    assert.doesNotMatch(scripts, /down (.* )?(-v|--volumes)\b/);
    // `docker compose config` without --quiet would print the resolved secrets.
    assert.doesNotMatch(scripts, /compose [^\n]*config(?! --quiet)/);
  });

  it('checks the gateway and runs the k6 smoke through Caddy', () => {
    assert.match(scripts, /npm run check:gateway -- --url http:\/\/127\.0\.0\.1:8080/);
    const k6 = all.find((step) => text(step['run']).includes('smoke.js'));
    assert.ok(k6, 'a k6 step');
    const toolsImage = /image:\s*(grafana\/k6:\S+)/.exec(
      repoFile('deploy/compose/tools.yaml'),
    )?.[1];
    assert.equal(map(k6['env'], 'k6 env')['K6_IMAGE'], toolsImage);
    assert.match(text(k6['run']), /BASE_URL=http:\/\/127\.0\.0\.1:8080/);
  });

  it('prints the container logs on failure and always stops the stack last', () => {
    const logs = all.find((step) => /docker compose [^\n]* logs /.test(text(step['run'])));
    assert.equal(logs?.['if'], 'failure()');
    const last = all.at(-1);
    assert.equal(last?.['if'], 'always()');
    assert.match(text(last?.['run']), /docker compose [^\n]* down /);
  });
});
