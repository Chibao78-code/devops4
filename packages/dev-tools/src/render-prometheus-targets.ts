// Usage: npm run prometheus:targets -- --mode dev|full [--set <job>=<host:port>[,...]]... [--skip <job>]...
//        [--label <job>:<name>=<value>]...
//        [--out <dir>]
// Writes observability/prometheus/targets/<job>.json (ignored by git) for a prometheus binary run on
// this machine: the targets of a committed mode (file_sd/<mode>), with the addresses given by --set,
// and no target for the jobs given by --skip. prometheus.yml is used unchanged, so the jobs, labels
// and limits are the committed ones (observability/README.md, "Native run").
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatTargetFile,
  parseArgs,
  parseTargetFile,
  renderTargets,
  scrapeJobs,
  type TargetFiles,
} from './prometheus-targets.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const prometheusDir = join(root, 'observability', 'prometheus');

const { options, problems } = parseArgs(process.argv.slice(2));
if (options === undefined) {
  for (const problem of problems) console.error(`error: ${problem}`);
  process.exit(2);
}

const sourceDir = join(prometheusDir, 'file_sd', options.mode);
const source: TargetFiles = new Map();
for (const file of readdirSync(sourceDir).filter((name) => name.endsWith('.json'))) {
  source.set(
    file.slice(0, -'.json'.length),
    parseTargetFile(readFileSync(join(sourceDir, file), 'utf8')),
  );
}

// Every job of prometheus.yml must have a file in the mode, otherwise the run would miss a job.
const configured = scrapeJobs(readFileSync(join(prometheusDir, 'prometheus.yml'), 'utf8'));
const missing = configured.filter((job) => !source.has(job.name)).map((job) => job.name);
if (missing.length > 0) {
  console.error(`error: file_sd/${options.mode} has no file for job(s) ${missing.join(', ')}`);
  process.exit(1);
}

const rendered = renderTargets(source, options);
if (rendered.problems.length > 0) {
  for (const problem of rendered.problems) console.error(`error: ${problem}`);
  process.exit(2);
}

const out = resolve(options.out);
mkdirSync(out, { recursive: true });
for (const [job, groups] of rendered.files) {
  writeFileSync(join(out, `${job}.json`), formatTargetFile(groups));
  const targets = groups.flatMap((group) => group.targets);
  console.log(
    `${job.padEnd(14)} ${targets.length > 0 ? targets.join(', ') : '(skipped: no target)'}`,
  );
}
console.log(`${rendered.files.size} job(s) written to ${out} from file_sd/${options.mode}.`);
