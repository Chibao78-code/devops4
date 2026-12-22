// .github/workflows/chaos-image.yml (architecture.md 10.1): game day images are built by hand from a
// chaos/* branch only, with pinned actions and the least permissions. Read as text: the workflow uses
// `permissions: {}`, which the YAML subset parser of dev-tools does not read.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const workflow = readFileSync(
  new URL('../../../.github/workflows/chaos-image.yml', import.meta.url),
  'utf8',
);

/** The lines of the top-level key `key`, up to the next top-level key. */
function topLevel(key: string): string {
  const match = new RegExp(`^${key}:.*\\n((?:[ #].*\\n|\\n)*)`, 'm').exec(workflow);
  assert.ok(match, `no top-level ${key}`);
  return match[0];
}

/** The text of job `name`, up to the next job. */
function job(name: string): string {
  const match = new RegExp(`^ {2}${name}:\\n((?: {4}.*\\n|\\n)*)`, 'm').exec(workflow);
  assert.ok(match, `no job ${name}`);
  return match[0];
}

describe('chaos-image.yml', () => {
  it('runs by hand only, with the two variants of plan 8.2', () => {
    const on = topLevel('on');
    assert.match(on, /^ {2}workflow_dispatch:$/m);
    assert.doesNotMatch(on, /^ {2}(push|pull_request|pull_request_target|schedule|workflow_run):/m);
    assert.match(on, /options: \[oversell, cardinality\]/);
  });

  it('grants nothing by default and only packages: write to the build job', () => {
    assert.match(workflow, /^permissions: \{\}$/m);
    assert.match(job('guard'), /^ {4}permissions: \{\}$/m);
    const build = job('build');
    assert.match(build, /^ {4}permissions:\n {6}contents: read\n {6}packages: write\n/m);
    assert.doesNotMatch(workflow, /pull_request_target|write-all|id-token: write/);
  });

  it('refuses main and every ref outside chaos/* before anything is built', () => {
    const guard = job('guard');
    assert.match(guard, /"\$REF" = refs\/heads\/main/);
    assert.match(guard, /"\$REF" != refs\/heads\/chaos\/\*/);
    assert.match(guard, /exit 1/);
    assert.match(job('build'), /^ {4}needs: guard$/m);
  });

  it('pins every action to a commit SHA and keeps the token out of the checkout', () => {
    const uses = [...workflow.matchAll(/uses: (\S+)/g)].map((m) => m[1] as string);
    assert.ok(uses.length >= 4);
    for (const action of uses) assert.match(action, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, action);
    assert.match(workflow, /persist-credentials: false/);
  });

  it('tags every app with the variant and sets CHAOS_VARIANT for the api only', () => {
    const build = job('build');
    assert.match(build, /app: \[api, worker, payment-mock, web\]/);
    assert.match(build, /TAG=sha-\$\{short\}-\$\{VARIANT\}/);
    assert.match(build, /if \[ "\$APP" = api \]; then\n\s+echo "CHAOS_VARIANT=\$\{VARIANT\}"/);
    // Inputs reach the scripts through env only (no ${{ }} inside run: script injection).
    for (const run of workflow.matchAll(/run: \|\n((?: {10}.*\n|\n)*)/g)) {
      assert.doesNotMatch(run[1] as string, /\$\{\{/, 'expression inside a run script');
    }
  });
});
