// Usage: npm run check:compose-env
// Compares deploy/compose/compose.yaml with .env.example, the Dockerfiles it builds, the Caddyfile and
// the config schemas of the apps (rules: compose-env.ts), without Docker. Exit code 0 when they agree.
import {
  COMPOSE_FILE,
  ENV_EXAMPLE,
  repoComposeEnvInput,
  repoComposeEnvProblems,
} from './repo-compose-env.ts';

const root = new URL('../../../', import.meta.url);
const input = repoComposeEnvInput(root);
for (const rule of input.rules) {
  const required = rule.reader.required.length === 0 ? 'none' : rule.reader.required.join(', ');
  console.log(
    `${rule.service}: ${rule.reader.reads.length} variables read by ${rule.reader.name}; required: ${required}`,
  );
}
console.log(`${input.documented.size} variables listed in ${ENV_EXAMPLE}`);

const problems = repoComposeEnvProblems(root);
for (const problem of problems) {
  console.error(`::error file=${COMPOSE_FILE}::${problem}`);
}
console.log(`${problems.length} problem(s) between ${COMPOSE_FILE}, ${ENV_EXAMPLE} and the apps.`);
process.exitCode = problems.length > 0 ? 1 : 0;
