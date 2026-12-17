import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parsePlanTasks, splitTableRow } from '../src/plan-tasks.ts';

const plan = readFileSync(new URL('../../../docs/plan.md', import.meta.url), 'utf8');

describe('splitTableRow', () => {
  it('keeps pipes inside code spans and escaped pipes', () => {
    assert.deepEqual(splitTableRow('| S9-01 | run `a | b` | x \\| y |'), [
      'S9-01',
      'run `a | b`',
      'x | y',
    ]);
  });
});

describe('parsePlanTasks on docs/plan.md', () => {
  const tasks = parsePlanTasks(plan);

  it('finds the 86 tasks announced in plan.md section 4', () => {
    assert.equal(tasks.length, 86);
  });

  it('finds every sprint with the expected number of tasks', () => {
    const perSprint = new Map<number, number>();
    for (const task of tasks) {
      perSprint.set(task.sprint, (perSprint.get(task.sprint) ?? 0) + 1);
    }
    assert.deepEqual(Object.fromEntries(perSprint), {
      0: 10,
      1: 14,
      2: 8,
      3: 9,
      4: 13,
      5: 16,
      6: 10,
      7: 6,
    });
  });

  it('has unique ids and non-empty acceptance criteria', () => {
    assert.equal(new Set(tasks.map((task) => task.id)).size, tasks.length);
    for (const task of tasks) {
      assert.notEqual(task.acceptance, '', task.id);
    }
  });

  it('reads the cells of a row', () => {
    const task = tasks.find((t) => t.id === 'S0-06');
    assert.equal(task?.sprint, 0);
    assert.match(task?.task ?? '', /^Compose cho PostgreSQL, Redis, Mailpit/);
    assert.equal(task?.acceptance, 'Mọi container ở trạng thái `healthy`');
  });
});
