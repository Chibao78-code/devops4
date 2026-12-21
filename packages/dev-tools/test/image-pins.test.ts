import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  findDockerfileImageRefs,
  findPinProblems,
  findYamlImageRefs,
  isDockerfile,
  isYaml,
  pinProblem,
} from '../src/image-pins.ts';

describe('pinProblem', () => {
  it('accepts specific version tags', () => {
    for (const ref of [
      'postgres:18.7-alpine',
      'redis:8.8.6-alpine',
      'axllent/mailpit:v1.35.1',
      'ghcr.io/google/cadvisor:v0.61.1',
      'localhost:5000/team/app:1.2.3',
    ]) {
      assert.equal(pinProblem(ref), undefined, ref);
    }
  });

  it('accepts digests', () => {
    assert.equal(pinProblem(`node@sha256:${'a'.repeat(64)}`), undefined);
  });

  it('rejects latest and missing tags', () => {
    assert.equal(pinProblem('postgres:latest'), 'uses the latest tag');
    assert.equal(pinProblem('postgres'), 'no tag, Docker would pull latest');
    assert.equal(pinProblem('localhost:5000/team/app'), 'no tag, Docker would pull latest');
  });

  it('rejects floating tags', () => {
    assert.match(pinProblem('node:alpine') ?? '', /not a specific version/);
    assert.match(pinProblem('postgres:18-alpine') ?? '', /not a specific version/);
  });

  it('allows variable tags unless they default to latest', () => {
    assert.equal(pinProblem('ghcr.io/acme/api:${IMAGE_TAG:?set IMAGE_TAG}'), undefined);
    assert.equal(pinProblem('${API_IMAGE}'), undefined);
    assert.equal(
      pinProblem('ghcr.io/acme/api:${IMAGE_TAG:-latest}'),
      'variable tag defaults to latest',
    );
  });
});

describe('findYamlImageRefs', () => {
  it('finds compose images, workflow containers and docker:// steps', () => {
    const yaml = [
      'services:',
      '  db:',
      '    image: postgres:18.7-alpine',
      '  cache:',
      '    image: "redis:latest" # comment',
      'jobs:',
      '  test:',
      '    container: node:26',
      '    steps:',
      '      - uses: docker://ghcr.io/gitleaks/gitleaks:v8.30.1',
      '      - uses: actions/checkout@v7',
    ].join('\n');
    assert.deepEqual(
      findYamlImageRefs('x.yaml', yaml).map((r) => `${r.line} ${r.ref}`),
      [
        '3 postgres:18.7-alpine',
        '5 redis:latest',
        '8 node:26',
        '10 ghcr.io/gitleaks/gitleaks:v8.30.1',
      ],
    );
  });

  it('finds images in *_IMAGE variables, which a docker run of a workflow step uses', () => {
    const yaml = [
      '      - name: k6 smoke',
      '        env:',
      '          K6_IMAGE: grafana/k6:2.4.0',
      "          OTHER_IMAGE: 'busybox' # no tag",
      '          IMAGE_TAG: 1.2.3',
      '          k6_image: lower-case/is-not:checked',
      '        run: docker run --rm "$K6_IMAGE" version',
    ].join('\n');
    assert.deepEqual(
      findYamlImageRefs('ci.yml', yaml).map((r) => `${r.line} ${r.ref}`),
      ['3 grafana/k6:2.4.0', '4 busybox'],
    );
  });
});

describe('findDockerfileImageRefs', () => {
  it('skips build stages and scratch, expands ARG defaults', () => {
    const dockerfile = [
      'ARG NODE_VERSION=26.15.0',
      'FROM node:${NODE_VERSION}-alpine AS build',
      'RUN npm ci',
      'FROM --platform=$BUILDPLATFORM build AS test',
      'FROM scratch AS empty',
      'FROM build',
    ].join('\n');
    assert.deepEqual(
      findDockerfileImageRefs('Dockerfile', dockerfile).map((r) => r.ref),
      ['node:26.15.0-alpine'],
    );
  });
});

describe('findPinProblems', () => {
  it('returns only unpinned references with their location', () => {
    const problems = findPinProblems([
      { file: 'a.yaml', line: 1, ref: 'postgres:18.7-alpine' },
      { file: 'a.yaml', line: 2, ref: 'redis' },
    ]);
    assert.deepEqual(problems, [
      { file: 'a.yaml', line: 2, ref: 'redis', reason: 'no tag, Docker would pull latest' },
    ]);
  });
});

describe('file filters', () => {
  it('recognises Dockerfiles and YAML files', () => {
    assert.ok(isDockerfile('apps/api/Dockerfile'));
    assert.ok(isDockerfile('apps/api/Dockerfile.dev'));
    assert.ok(isDockerfile('deploy/oversell.Dockerfile'));
    assert.ok(!isDockerfile('docs/Dockerfile-notes.md'));
    assert.ok(isYaml('deploy/compose/compose.yaml'));
    assert.ok(isYaml('.github/workflows/ci.yml'));
    assert.ok(!isYaml('package.json'));
  });
});
