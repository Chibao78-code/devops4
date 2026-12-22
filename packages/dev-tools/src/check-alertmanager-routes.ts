// Usage: npm run check:alertmanager-routes -- [--amtool <path>]   (or $env:AMTOOL_BIN, default amtool)
// Runs every case of observability/alertmanager/routes.cases through amtool config routes test and
// exits 1 when an alert would reach another receiver than the case expects (plan S4-05), or when the
// route it reaches applies other timings than the case names (D52).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { amtoolArgs, parseRouteCases, routeTimingProblems } from './alertmanager-routes.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const configFile = join(root, 'observability', 'alertmanager', 'alertmanager.yml');
const casesFile = join(root, 'observability', 'alertmanager', 'routes.cases');

const flag = process.argv.indexOf('--amtool');
const amtool =
  (flag >= 0 ? process.argv[flag + 1] : undefined) ?? process.env['AMTOOL_BIN'] ?? 'amtool';

const cases = parseRouteCases(readFileSync(casesFile, 'utf8'));
let failed = 0;
for (const routeCase of cases) {
  const run = spawnSync(amtool, amtoolArgs(configFile, routeCase), { encoding: 'utf8' });
  if (run.error !== undefined) {
    console.error(`error: cannot run ${amtool}: ${run.error.message}`);
    process.exit(2);
  }
  const got = run.stdout.trim().split(/\r?\n/).at(-1) ?? '';
  const ok = run.status === 0;
  if (!ok) failed += 1;
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} line ${routeCase.line}: ${routeCase.labels.join(' ')} -> ${got}` +
      (ok ? '' : ` (expected ${routeCase.receiver}) ${run.stderr.trim()}`),
  );
}
const timingProblems = routeTimingProblems(readFileSync(configFile, 'utf8'), cases);
for (const problem of timingProblems) console.log(`FAIL ${problem}`);
failed += timingProblems.length;
console.log(`${cases.length} routing case(s), ${failed} failed.`);
process.exit(failed === 0 ? 0 : 1);
