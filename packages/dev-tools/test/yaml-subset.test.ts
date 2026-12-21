import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { isYamlMap, parseYamlSubset, YamlSubsetError } from '../src/yaml-subset.ts';

const repoFile = (path: string) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

describe('parseYamlSubset', () => {
  it('reads block mappings, sequences, quoted and plain scalars, and drops comments', () => {
    const yaml = [
      '# header',
      'name: flashmart',
      'services:',
      '  web:',
      "    restart: 'no' # quoted, so not a boolean",
      '    user: "65534:65534"',
      '    ports:',
      "      - '127.0.0.1:3000:3000' # app",
      '      - 127.0.0.1:9401:9401',
      '    empty:',
      "    text: it's #not a comment",
      '    command: sh -c "echo a: b"',
      'list:',
      '- a',
      '- b',
    ].join('\n');
    assert.deepEqual(parseYamlSubset(yaml), {
      name: 'flashmart',
      services: {
        web: {
          restart: 'no',
          user: '65534:65534',
          ports: ['127.0.0.1:3000:3000', '127.0.0.1:9401:9401'],
          empty: null,
          text: "it's",
          command: 'sh -c "echo a: b"',
        },
      },
      list: ['a', 'b'],
    });
  });

  it('reads flow sequences, also over several lines with a trailing comma', () => {
    const yaml = [
      "a: ['CMD', '/mailpit', 'readyz']",
      'b: [default, app]',
      'c:',
      '  [',
      "    'CMD-SHELL',",
      `    'wget -q -O /dev/null "http://127.0.0.1:$\${PORT}/readyz" || exit 1',`,
      '  ]',
      'd: [[x, y], z]',
    ].join('\n');
    assert.deepEqual(parseYamlSubset(yaml), {
      a: ['CMD', '/mailpit', 'readyz'],
      b: ['default', 'app'],
      c: ['CMD-SHELL', 'wget -q -O /dev/null "http://127.0.0.1:$${PORT}/readyz" || exit 1'],
      d: [['x', 'y'], 'z'],
    });
  });

  it('reads a sequence of mappings whose first key is on the dash line', () => {
    const yaml = [
      'config:',
      '  - subnet: 10.89.0.0/24',
      '    ip_range: 10.89.0.128/25',
      '  - subnet: 10.90.0.0/24',
    ].join('\n');
    assert.deepEqual(parseYamlSubset(yaml), {
      config: [{ subnet: '10.89.0.0/24', ip_range: '10.89.0.128/25' }, { subnet: '10.90.0.0/24' }],
    });
  });

  it('resolves anchors, aliases and merge keys; written keys win over merged ones', () => {
    const yaml = [
      'x-base: &base',
      '  restart: unless-stopped',
      '  profiles: [app]',
      'x-env: &env',
      '  A: one',
      '  B: two',
      'x-db: &db',
      '  B: three',
      '  C: four',
      'services:',
      '  api:',
      '    <<: *base',
      "    restart: 'no'",
      '    build: &api-build',
      '      context: ../..',
      '    environment:',
      '      <<: [*env, *db]',
      '      C: five',
      '  migrate:',
      '    build: *api-build',
    ].join('\n');
    const parsed = parseYamlSubset(yaml);
    assert.ok(isYamlMap(parsed) && isYamlMap(parsed['services']));
    assert.deepEqual(parsed['services'], {
      api: {
        restart: 'no',
        profiles: ['app'],
        build: { context: '../..' },
        // The first merged mapping wins over the second, the written key over both.
        environment: { A: 'one', B: 'two', C: 'five' },
      },
      migrate: { build: { context: '../..' } },
    });
  });

  it('reads block scalars: | keeps line breaks, > folds them, - and + chomp', () => {
    const yaml = [
      'jobs:',
      '  a:',
      '    steps:',
      '      - run: |',
      '          set -euo pipefail',
      '          echo "# not a comment" \'x\' [',
      '',
      '            indented',
      '      - name: folded',
      '        options: >-',
      '          --health-cmd "pg_isready"',
      '          --health-interval 5s',
      '      - keep: |+',
      '          a',
      '',
      '    after: done',
    ].join('\n');
    assert.deepEqual(parseYamlSubset(yaml), {
      jobs: {
        a: {
          steps: [
            { run: 'set -euo pipefail\necho "# not a comment" \'x\' [\n\n  indented\n' },
            { name: 'folded', options: '--health-cmd "pg_isready" --health-interval 5s' },
            { keep: 'a\n\n' },
          ],
          after: 'done',
        },
      },
    });
  });

  it('refuses what it does not support, with the line', () => {
    const cases: [string, RegExp][] = [
      ['a: |2\n  text', /line 1: block scalar indentation/],
      ['a: {b: c}', /line 1: unsupported YAML/],
      ['a: !!str x', /line 1: unsupported YAML/],
      ['a: *missing', /line 1: unknown alias/],
      ['---\na: b', /line 1: directives/],
      ['a: b\na: c', /line 2: duplicate/],
      ['a:\n\tb: c', /line 2: tab/],
      ["a: 'open", /line 1: unterminated quoted/],
      ['a: [b, c', /line 1: unterminated flow/],
      ['a: b\n  c: d', /line 2: unexpected indentation/],
      ['a: [b] c', /line 1: text after a flow sequence/],
    ];
    for (const [yaml, message] of cases) {
      assert.throws(() => parseYamlSubset(yaml), YamlSubsetError, yaml);
      assert.throws(() => parseYamlSubset(yaml), message, yaml);
    }
  });

  it('reads the Compose files and the CI workflow of this repository', () => {
    for (const path of [
      'deploy/compose/compose.yaml',
      'deploy/compose/tools.yaml',
      '.github/workflows/ci.yml',
    ]) {
      const parsed = parseYamlSubset(repoFile(path));
      assert.ok(isYamlMap(parsed), path);
    }
    const compose = parseYamlSubset(repoFile('deploy/compose/compose.yaml'));
    assert.ok(isYamlMap(compose) && isYamlMap(compose['services']));
    const api = compose['services']['api'];
    assert.ok(isYamlMap(api) && isYamlMap(api['environment']));
    // From the merge of x-app-env and x-database-env, plus the service's own keys.
    assert.equal(api['environment']['APP_ENV'], '${APP_ENV:-local}');
    assert.equal(api['environment']['POSTGRES_HOST'], 'postgres');
    assert.equal(api['environment']['PORT'], '4000');
    assert.deepEqual(api['profiles'], ['app']);
  });
});
