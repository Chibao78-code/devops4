import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  backlogProblems,
  ciJobNames,
  issueBody,
  issueTitle,
  protectionPayload,
  sameStatusNames,
  statusFieldInput,
  type Backlog,
} from '../src/github.ts';
import { parsePlanTasks, type PlanTask } from '../src/plan-tasks.ts';

const repoFile = (path: string) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const backlog = JSON.parse(repoFile('.github/backlog.json')) as Backlog;
const tasks = parsePlanTasks(repoFile('docs/plan.md'));

describe('.github/backlog.json', () => {
  it('matches docs/plan.md: every Sprint 0 and 1 task has area, type and prio labels', () => {
    assert.deepEqual(backlogProblems(backlog, tasks), []);
  });

  it('defines the labels listed in plan.md section 2.4', () => {
    assert.deepEqual(
      backlog.labels.map((label) => label.name),
      [
        'area:app',
        'area:obs',
        'area:aws',
        'area:ci',
        'type:feature',
        'type:bug',
        'type:chore',
        'type:docs',
        'prio:p1',
        'prio:p2',
      ],
    );
  });

  it('defines the board columns listed in plan.md section 2.4', () => {
    assert.deepEqual(
      backlog.project.statuses.map((status) => status.name),
      ['Backlog', 'Ready', 'In progress', 'In review', 'Done'],
    );
  });

  it('reports a task without labels and an undefined label', () => {
    const broken: Backlog = structuredClone(backlog);
    delete broken.issues.labels['S0-01'];
    broken.issues.labels['S0-02'] = ['area:nope', 'type:chore', 'prio:p1'];
    assert.deepEqual(backlogProblems(broken, tasks), [
      'S0-01: no labels in backlog.json',
      'S0-02: label area:nope is not defined',
    ]);
  });
});

describe('ciJobNames', () => {
  it('reads the job names of the real CI workflow (the required checks)', () => {
    assert.deepEqual(ciJobNames(repoFile('.github/workflows/ci.yml')), [
      'lint',
      'typecheck',
      'test',
      'integration',
      'images',
      'stack',
      'gitleaks',
    ]);
  });

  it('ignores step names and names outside jobs', () => {
    const yaml = [
      'name: CI',
      'jobs:',
      '  a:',
      '    name: first',
      '    steps:',
      '      - name: step',
      '  b:',
      "    name: 'second'",
    ].join('\n');
    assert.deepEqual(ciJobNames(yaml), ['first', 'second']);
  });

  it('requires the observability jobs too: they run on every pull request (D49)', () => {
    assert.deepEqual(ciJobNames(repoFile('.github/workflows/observability.yml')), [
      'prometheus-config',
      'grafana-dashboards',
      'compose-config',
      'tempo-config',
      'loki-config',
      'alloy-config',
      'alertmanager-config',
    ]);
    const workflow = repoFile('.github/workflows/observability.yml');
    assert.match(workflow, /^on:\s*\n\s+pull_request:\s*$/m, 'observability.yml runs on every PR');
    assert.doesNotMatch(
      workflow,
      /^\s+paths:/m,
      'a path filter would leave a required check pending',
    );
  });
});

describe('protectionPayload', () => {
  it('blocks direct pushes to main for everyone and requires the checks', () => {
    const payload = protectionPayload(['lint', 'test']);
    assert.equal(payload['enforce_admins'], true);
    assert.deepEqual(payload['required_status_checks'], {
      strict: true,
      contexts: ['lint', 'test'],
    });
    assert.equal(
      (payload['required_pull_request_reviews'] as Record<string, unknown>)[
        'required_approving_review_count'
      ],
      0,
    );
    assert.equal(payload['allow_force_pushes'], false);
    assert.equal(payload['allow_deletions'], false);
    assert.equal(payload['restrictions'], null);
  });
});

describe('issues', () => {
  const task: PlanTask = {
    id: 'S1-04',
    sprint: 1,
    task: 'api: đặt hàng',
    acceptance: 'Không âm tồn kho',
  };

  it('builds the title from the plan id and task', () => {
    assert.equal(issueTitle(task), 'S1-04: api: đặt hàng');
    const long = issueTitle({ ...task, task: 'x'.repeat(300) });
    assert.equal(long.length, 120);
    assert.ok(long.endsWith('…'));
  });

  it('puts the acceptance criteria and the Definition of Done in the body', () => {
    const body = issueBody(task);
    assert.match(body, /## Acceptance criteria\n\n- \[ \] Không âm tồn kho/);
    assert.match(body, /- \[ \] Không có secret trong code hay lịch sử Git/);
    assert.match(body, /Nguồn: docs\/plan\.md, Sprint 1, S1-04\./);
  });
});

describe('status field', () => {
  const desired = backlog.project.statuses;

  it('compares option names in order', () => {
    assert.ok(
      sameStatusNames(
        desired.map((s, i) => ({ id: String(i), name: s.name })),
        desired,
      ),
    );
    assert.ok(!sameStatusNames([{ id: '1', name: 'Todo' }], desired));
  });

  it('keeps the id of options that already exist', () => {
    const input = statusFieldInput(
      'FIELD',
      [
        { id: 'a', name: 'Todo' },
        { id: 'b', name: 'In Progress' },
        { id: 'c', name: 'Done' },
      ],
      desired,
    );
    const options = input['singleSelectOptions'] as { id?: string; name: string }[];
    assert.equal(input['fieldId'], 'FIELD');
    assert.deepEqual(
      options.map((o) => `${o.id ?? '-'} ${o.name}`),
      ['- Backlog', '- Ready', 'b In progress', '- In review', 'c Done'],
    );
  });
});
