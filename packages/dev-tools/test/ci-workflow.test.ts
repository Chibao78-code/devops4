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
