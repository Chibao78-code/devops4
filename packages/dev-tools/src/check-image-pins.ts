// Usage: npm run check:images
// Scans tracked and new (not ignored) files for container images and fails when one is not pinned.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  findDockerfileImageRefs,
  findPinProblems,
  findYamlImageRefs,
  isDockerfile,
  isYaml,
  type ImageRef,
} from './image-pins.ts';

const files = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
  {
    encoding: 'utf8',
  },
)
  .split('\0')
  .filter((path) => path !== '');

const refs: ImageRef[] = [];
for (const file of files) {
  if (isYaml(file)) {
    refs.push(...findYamlImageRefs(file, readFileSync(file, 'utf8')));
  } else if (isDockerfile(file)) {
    refs.push(...findDockerfileImageRefs(file, readFileSync(file, 'utf8')));
  }
}

const problems = findPinProblems(refs);
const failed = new Set(problems.map((p) => `${p.file}:${p.line}`));

for (const ref of refs) {
  const status = failed.has(`${ref.file}:${ref.line}`) ? 'FAIL' : 'ok  ';
  console.log(`${status} ${ref.file}:${ref.line} ${ref.ref}`);
}
for (const problem of problems) {
  console.error(
    `::error file=${problem.file},line=${problem.line}::${problem.ref}: ${problem.reason}`,
  );
}

console.log(`${refs.length} image reference(s), ${problems.length} not pinned.`);
process.exitCode = problems.length > 0 ? 1 : 0;
