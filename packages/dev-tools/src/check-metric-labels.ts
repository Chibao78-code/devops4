// Usage: npm run check:metric-labels
// GD-5 action item: fails when a metric definition of a service or package declares a forbidden
// label such as user_id (src/metric-labels.ts). Scans tracked and new (not ignored) files.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  FORBIDDEN_METRIC_LABELS,
  findForbiddenLabels,
  isMetricSource,
  LABEL_ALLOWANCES,
  unallowed,
} from './metric-labels.ts';

const files = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
  { encoding: 'utf8' },
)
  .split('\0')
  .filter(isMetricSource);

const found = files.flatMap((file) => findForbiddenLabels(file, readFileSync(file, 'utf8')));
const problems = unallowed(found);

for (const problem of found) {
  const allowance = LABEL_ALLOWANCES.find(
    (a) => a.file === problem.file && a.label === problem.label,
  );
  if (allowance !== undefined) {
    console.log(`allowed ${problem.file}:${problem.line} ${problem.label}: ${allowance.reason}`);
  }
}
for (const problem of problems) {
  console.error(
    `FAIL ${problem.file}:${problem.line} label "${problem.label}" is forbidden on metrics ` +
      `(ids, personal data and free text explode the series; architecture.md 7.1)`,
  );
}
console.log(
  `${files.length} source file(s), forbidden labels: ${FORBIDDEN_METRIC_LABELS.join(', ')}; ` +
    `${problems.length} problem(s).`,
);
process.exitCode = problems.length > 0 ? 1 : 0;
