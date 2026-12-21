import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  caddyfileEnv,
  composeEnvProblems,
  dockerfileEnv,
  envFileKeys,
  interpolations,
  schemaEnv,
  type ComposeEnvInput,
  type EnvReader,
} from '../src/compose-env.ts';
import { APP_READERS, COMPOSE_FILE, repoComposeEnvProblems } from '../src/repo-compose-env.ts';
import { parseYamlSubset } from '../src/yaml-subset.ts';

const root = new URL('../../../', import.meta.url);
const composeText = readFileSync(new URL(COMPOSE_FILE, root), 'utf8').replace(/\r\n/g, '\n');

/** The real compose.yaml with one line replaced. */
function composeVariant(from: string, to: string): string {
  assert.ok(composeText.includes(from), from);
  return composeText.replace(from, to);
}

describe('compose.yaml of this repository', () => {
  it('gives every service the variables its process reads, and only those', () => {
    assert.deepEqual(repoComposeEnvProblems(root), []);
  });

  it('knows the required variables of every app from its schema', () => {
    const required = Object.fromEntries(
      Object.entries(APP_READERS).map(([service, reader]) => [
        service,
        [...reader.required].sort(),
      ]),
    );
    assert.deepEqual(required, {
      migrate: ['POSTGRES_PASSWORD'],
      api: ['JWT_SECRET', 'PAYMENT_HMAC_SECRET', 'POSTGRES_PASSWORD'],
      worker: ['POSTGRES_PASSWORD', 'REVALIDATE_TOKEN'],
      'payment-mock': ['PAYMENT_HMAC_SECRET'],
      web: ['REVALIDATE_TOKEN'],
    });
  });

  it('fails when a required secret of the api is no longer passed', () => {
    const problems = repoComposeEnvProblems(
      root,
      composeVariant('      JWT_SECRET: ${JWT_SECRET:-}\n', ''),
    );
    assert.deepEqual(problems, [
      'api: apps/api/src/config.ts (apiEnv) requires JWT_SECRET, but compose.yaml does not set it',
    ]);
  });

  it('fails when the api gets a variable it does not read, or a value that may be empty', () => {
    const problems = repoComposeEnvProblems(
      root,
      composeVariant(
        '      JWT_SECRET: ${JWT_SECRET:-}\n',
        '      JWT_SECRET: ${JWT_SECRETS:-}\n      JWT_SECERT: x\n',
      ),
    );
    assert.deepEqual(problems, [
      'api: compose.yaml sets JWT_SECERT, which apps/api/src/config.ts (apiEnv) does not read',
      'api: apps/api/src/config.ts (apiEnv) requires JWT_SECRET, which comes only from JWT_SECRETS, ' +
        'which .env.example does not list, and has no default',
      'compose.yaml interpolates JWT_SECRETS, which .env.example does not list',
    ]);
  });

  it('fails when a variable read by Caddy is renamed in compose.yaml', () => {
    const problems = repoComposeEnvProblems(
      root,
      composeVariant('      WEB_UPSTREAM: web:3000\n', '      WEB_UPSTREAMS: web:3000\n'),
    );
    assert.deepEqual(problems, [
      'caddy: compose.yaml sets WEB_UPSTREAMS, which deploy/caddy/Caddyfile does not read',
    ]);
  });
});

describe('interpolations', () => {
  it('finds every form, skips $$ and keeps the literal text', () => {
    assert.deepEqual(interpolations('127.0.0.1:${PORT:-8080}:$PORT'), {
      found: [
        { name: 'PORT', operator: ':-', argument: '8080' },
        { name: 'PORT', operator: '', argument: '' },
      ],
      literal: '127.0.0.1::',
    });
    assert.deepEqual(
      interpolations('${A:?set A in .env}${B-x}${C?}${D:+y}${E+}${F}').found.map((part) => [
        part.name,
        part.operator,
        part.argument,
      ]),
      [
        ['A', ':?', 'set A in .env'],
        ['B', '-', 'x'],
        ['C', '?', ''],
        ['D', ':+', 'y'],
        ['E', '+', ''],
        ['F', '', ''],
      ],
    );
    assert.deepEqual(interpolations('wget "http://127.0.0.1:$${INTERNAL_PORT}/readyz"'), {
      found: [],
      literal: 'wget "http://127.0.0.1:${INTERNAL_PORT}/readyz"',
    });
    assert.deepEqual(
      interpolations('${A:-${B}}').found.map((part) => part.argument),
      ['${B}'],
    );
    assert.throws(() => interpolations('${}'), /invalid interpolation/);
    assert.throws(() => interpolations('${A'), /invalid interpolation/);
  });
});

describe('envFileKeys, caddyfileEnv, dockerfileEnv, schemaEnv', () => {
  it('reads the keys of a dotenv file', () => {
    const text = '# comment\nA=1\n  B=\nexport C=x\n#D=4\nnot a line\nE="a b"\n';
    assert.deepEqual([...envFileKeys(text)], ['A', 'B', 'C', 'E']);
  });

  it('reads the placeholders of a Caddyfile; {$NAME} without a default is required', () => {
    const text = [
      '# {$IN_A_COMMENT} is not read',
      'http://:{$PORT:8080} {',
      '  reverse_proxy {$UPSTREAM}',
      '  @x expression `{env.SECRET} != ""`',
      '}',
    ].join('\n');
    const reader = caddyfileEnv('Caddyfile', text);
    assert.deepEqual([...reader.reads].sort(), ['PORT', 'SECRET', 'UPSTREAM']);
    assert.deepEqual(reader.required, ['UPSTREAM']);
  });

  it('reads the ENV of the final stage of a Dockerfile', () => {
    const text = [
      'FROM node:26.15.0-alpine AS deps',
      'ENV IN_DEPS=1',
      'FROM node:26.15.0-alpine',
      'ARG VERSION=0.0.0-dev',
      'ENV NODE_ENV=production \\',
      '    VERSION=${VERSION} \\',
      '    NAME="two words"',
      'ENV LEGACY value with spaces',
    ].join('\n');
    assert.deepEqual(dockerfileEnv(text), {
      NODE_ENV: 'production',
      VERSION: '${VERSION}',
      NAME: 'two words',
      LEGACY: 'value with spaces',
    });
  });

  it('finds the required keys of a schema: those that refuse undefined', () => {
    const accepts = { safeParse: () => ({ success: true }) };
    const refusesUndefined = {
      safeParse: (value: unknown) => ({ success: value !== undefined }),
    };
    const reader = schemaEnv('app', { shape: { A: accepts, B: refusesUndefined } }, ['EXTRA']);
    assert.deepEqual(reader, { name: 'app', reads: ['A', 'B', 'EXTRA'], required: ['B'] });
  });
});

describe('composeEnvProblems', () => {
  const app: EnvReader = { name: 'app', reads: ['A', 'B', 'C', 'D'], required: ['A'] };
  const input = (compose: string, documented: string[] = ['A']): ComposeEnvInput => ({
    compose: parseYamlSubset(compose),
    documented: new Set(documented),
    rules: [{ service: 'app', reader: app, imageEnv: { D: 'image' } }],
    thirdParty: ['db'],
    shellOnly: ['VERSION'],
  });
  const service = (environment: string[], extra: string[] = []) =>
    [
      'services:',
      '  db:',
      '    image: postgres:18.7-alpine',
      '    environment:',
      '      POSTGRES_PASSWORD: ${DB_PASSWORD:?set it}',
      '  app:',
      '    build:',
      '      args:',
      '        VERSION: ${VERSION:-0.0.0-dev}',
      ...extra,
      '    environment:',
      ...environment.map((line) => `      ${line}`),
    ].join('\n');

  it('accepts a required variable from .env.example, a literal, a default, :? or the image', () => {
    // VERSION is shell-only and never documented: only a default, :? or a literal part can make
    // these values safe.
    for (const value of [
      '${A:-}',
      'literal',
      '${VERSION:-0.0.0-dev}',
      '${VERSION:?set it}',
      'v${VERSION}',
    ]) {
      assert.deepEqual(
        composeEnvProblems(input(service([`A: '${value}'`]), ['A', 'DB_PASSWORD'])),
        [],
        value,
      );
    }
    const fromImage: ComposeEnvInput = {
      ...input(service(['B: b'])),
      rules: [{ service: 'app', reader: app, imageEnv: { A: 'from-image' } }],
      documented: new Set(['DB_PASSWORD']),
    };
    assert.deepEqual(composeEnvProblems(fromImage), []);
  });

  it('reports a required variable that is missing, empty or from an undocumented variable', () => {
    assert.deepEqual(composeEnvProblems(input(service(['B: b']), ['DB_PASSWORD'])), [
      'app: app requires A, but compose.yaml does not set it',
    ]);
    assert.deepEqual(composeEnvProblems(input(service(["A: ''"]), ['DB_PASSWORD'])), [
      'app: app requires A, which is set to an empty value',
    ]);
    assert.deepEqual(composeEnvProblems(input(service(['A: ${SECRET:-}']), ['DB_PASSWORD'])), [
      'app: app requires A, which comes only from SECRET, which .env.example does not list, and has no default',
      'compose.yaml interpolates SECRET, which .env.example does not list',
    ]);
    // `A:` without a value and the list form `- A` take A from where Compose runs.
    assert.deepEqual(composeEnvProblems(input(service(['A:']), ['A', 'DB_PASSWORD'])), []);
    assert.deepEqual(composeEnvProblems(input(service(['- A=x', '- B']), ['DB_PASSWORD'])), []);
  });

  it('reports a variable the service does not read, and a documented one it does not get', () => {
    assert.deepEqual(
      composeEnvProblems(input(service(['A: a', 'TYPO: x']), ['A', 'C', 'D', 'DB_PASSWORD'])),
      [
        'app: compose.yaml sets TYPO, which app does not read',
        // D comes from the image, so only C is missing.
        'app: .env.example lists C, which app reads, but compose.yaml does not pass it, so a value in .env has no effect on app',
      ],
    );
  });

  it('reports undocumented interpolations anywhere, except shell-only ones and $$', () => {
    const compose = service(
      ['A: a', 'B: ${LOG_LEVEL:-info}'],
      ['    healthcheck:', `      test: ['CMD-SHELL', 'wget http://127.0.0.1:$\${PORT}/']`],
    );
    assert.deepEqual(composeEnvProblems(input(compose, ['A'])), [
      'compose.yaml interpolates DB_PASSWORD, which .env.example does not list',
      'compose.yaml interpolates LOG_LEVEL, which .env.example does not list',
    ]);
  });

  it('reports services without a rule, rules without a service and env_file', () => {
    const compose = [
      'services:',
      '  app:',
      '    env_file: app.env',
      '    environment:',
      '      A: a',
      '  other:',
      '    image: busybox:1.37.0',
    ].join('\n');
    const problems = composeEnvProblems({
      ...input(compose),
      rules: [
        { service: 'app', reader: app },
        { service: 'gone', reader: app },
      ],
    });
    assert.deepEqual(problems, [
      'other: a service without a rule in the check: say what reads its variables',
      'app: env_file is not checked; set the variables in environment',
      'gone: not a service of compose.yaml',
    ]);
  });
});
