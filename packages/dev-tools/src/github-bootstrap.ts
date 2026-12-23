// Creates the GitHub side of the project (plan S0-01, S0-02):
//   repo      public repo, squash-only merges, push of the local main branch
//   protection  main only changes through a pull request with the CI checks green, admins included
//   labels    labels from .github/backlog.json
//   project   GitHub Project with the columns Backlog, Ready, In progress, In review, Done
//   issues    one issue per task of the selected sprints in docs/plan.md, added to the project
//
// Usage (from the repo root, after `gh auth login --scopes project,workflow`):
//   npm run github:bootstrap -- --dry-run          print every command, change nothing
//   npm run github:bootstrap                       run all steps (safe to re-run)
//   npm run github:bootstrap -- --only labels,issues
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  UPDATE_STATUS_FIELD_MUTATION,
  backlogProblems,
  ciJobNames,
  issueBody,
  issueTitle,
  protectionPayload,
  sameStatusNames,
  statusFieldInput,
  type Backlog,
  type ExistingOption,
} from './github.ts';
import { parsePlanTasks } from './plan-tasks.ts';

const STEPS = ['repo', 'protection', 'labels', 'project', 'issues'] as const;
type Step = (typeof STEPS)[number];

interface Project {
  number: number | string;
  url: string;
}

interface ListedProject extends Project {
  title: string;
}

const { values } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    owner: { type: 'string' },
    only: { type: 'string' },
  },
});
const dryRun = values['dry-run'];
const steps = parseSteps(values.only);

const backlog = JSON.parse(readFileSync('.github/backlog.json', 'utf8')) as Backlog;
const tasks = parsePlanTasks(readFileSync('docs/plan.md', 'utf8'));
const problems = backlogProblems(backlog, tasks);
if (problems.length > 0) {
  fail(`.github/backlog.json does not match docs/plan.md:\n  ${problems.join('\n  ')}`);
}

if (!dryRun) {
  checkAuth(steps);
}
const owner = resolveOwner();
const fullName = `${owner}/${backlog.repo.name}`;
console.log(
  `${dryRun ? '[dry-run] ' : ''}GitHub bootstrap for ${fullName}, steps: ${steps.join(', ')}`,
);

if (steps.includes('repo')) stepRepo();
if (steps.includes('protection')) stepProtection();
if (steps.includes('labels')) stepLabels();
const project = steps.includes('project') || steps.includes('issues') ? stepProject() : undefined;
if (steps.includes('issues') && project) stepIssues(project);
checkCodeOwners();
console.log('Done.');

function stepRepo(): void {
  section('repo');
  const exists = read('gh', ['repo', 'view', fullName, '--json', 'name']) !== undefined;
  const origin = read('git', ['remote', 'get-url', 'origin']);
  if (exists) {
    console.log(`${fullName} already exists.`);
    if (origin === undefined) {
      change('git', ['remote', 'add', 'origin', `https://github.com/${fullName}.git`]);
    }
  } else {
    if (origin !== undefined) {
      fail(`git remote "origin" already points to ${origin}. Rename or remove it first.`);
    }
    change('gh', [
      'repo',
      'create',
      backlog.repo.name,
      '--public',
      '--description',
      backlog.repo.description,
      '--source',
      '.',
      '--remote',
      'origin',
    ]);
  }
  // Linear history on main needs squash (or rebase) merges; CONTRIBUTING.md asks for squash.
  change('gh', [
    'repo',
    'edit',
    fullName,
    '--enable-squash-merge',
    '--enable-merge-commit=false',
    '--enable-rebase-merge=false',
    '--delete-branch-on-merge',
  ]);
  const remoteMain = read('git', ['ls-remote', '--heads', 'origin', 'main']);
  if (remoteMain) {
    console.log('origin/main already exists, not pushing.');
  } else {
    change('git', ['push', '-u', 'origin', 'main']);
  }
}

function stepProtection(): void {
  section('protection');
  // Every job of ci.yml and observability.yml: both run on every pull request, so each job always
  // reports a status (D42, D49). terraform.yml has a path filter and is never required.
  const checks = ['.github/workflows/ci.yml', '.github/workflows/observability.yml'].flatMap(
    (file) => ciJobNames(readFileSync(file, 'utf8')),
  );
  if (checks.length === 0) {
    fail('No job names found in .github/workflows/ci.yml and observability.yml');
  }
  console.log(`Required checks (job names in ci.yml and observability.yml): ${checks.join(', ')}`);
  const path = `repos/${fullName}/branches/main/protection`;
  change(
    'gh',
    ['api', '--method', 'PUT', path, '--input', '-'],
    JSON.stringify(protectionPayload(checks)),
  );
  const summary = read('gh', [
    'api',
    path,
    '--jq',
    '{enforce_admins: .enforce_admins.enabled, approvals: .required_pull_request_reviews.required_approving_review_count, checks: .required_status_checks.contexts, linear_history: .required_linear_history.enabled, force_pushes: .allow_force_pushes.enabled}',
  ]);
  if (summary) console.log(`Protection now: ${summary}`);
}

function stepLabels(): void {
  section('labels');
  for (const label of backlog.labels) {
    change('gh', [
      'label',
      'create',
      label.name,
      '--repo',
      fullName,
      '--color',
      label.color,
      '--description',
      label.description,
      '--force',
    ]);
  }
}

function stepProject(): Project {
  section('project');
  const title = backlog.project.title;
  const listed = read('gh', [
    'project',
    'list',
    '--owner',
    owner,
    '--format',
    'json',
    '--limit',
    '100',
  ]);
  const projects = listed ? (JSON.parse(listed) as { projects: ListedProject[] }).projects : [];
  let project: Project | undefined = projects.find((p) => p.title === title);
  if (project) {
    console.log(`Project "${title}" already exists: ${project.url}`);
  } else {
    const created = change('gh', [
      'project',
      'create',
      '--owner',
      owner,
      '--title',
      title,
      '--format',
      'json',
    ]);
    project = created ? (JSON.parse(created) as Project) : { number: '<project-number>', url: '' };
  }
  const number = String(project.number);

  try {
    change('gh', ['project', 'link', number, '--owner', owner, '--repo', fullName]);
  } catch (error) {
    console.warn(
      `Could not link the project to ${fullName} (it may already be linked): ${String(error)}`,
    );
  }

  const desired = backlog.project.statuses;
  if (dryRun) {
    console.log(
      `[dry-run] would set the Status field options to: ${desired.map((s) => s.name).join(', ')}`,
    );
    return project;
  }
  const fields = read('gh', [
    'project',
    'field-list',
    number,
    '--owner',
    owner,
    '--format',
    'json',
  ]);
  const status = fields
    ? (
        JSON.parse(fields) as { fields: { id: string; name: string; options?: ExistingOption[] }[] }
      ).fields.find((field) => field.name === 'Status')
    : undefined;
  if (!status?.options) {
    console.warn('No single-select "Status" field found; create the columns by hand.');
  } else if (sameStatusNames(status.options, desired)) {
    console.log('Status columns are already correct.');
  } else {
    const items = read('gh', [
      'project',
      'item-list',
      number,
      '--owner',
      owner,
      '--format',
      'json',
      '--limit',
      '1',
    ]);
    const count = items ? (JSON.parse(items) as { items: unknown[] }).items.length : -1;
    if (count !== 0) {
      // Replacing options can clear the status of existing items, so only do it on an empty board.
      console.warn(
        `The project already has items; set the Status columns by hand to: ${desired.map((s) => s.name).join(', ')}`,
      );
    } else {
      change(
        'gh',
        ['api', 'graphql', '--input', '-'],
        JSON.stringify({
          query: UPDATE_STATUS_FIELD_MUTATION,
          variables: { input: statusFieldInput(status.id, status.options, desired) },
        }),
      );
    }
  }
  return project;
}

function stepIssues(project: Project): void {
  section('issues');
  const selected = tasks.filter((task) => backlog.issues.sprints.includes(task.sprint));
  const listed = read('gh', [
    'issue',
    'list',
    '--repo',
    fullName,
    '--state',
    'all',
    '--limit',
    '500',
    '--json',
    'number,title,url',
  ]);
  const existing = listed ? (JSON.parse(listed) as { title: string; url: string }[]) : [];
  const number = String(project.number);
  let created = 0;

  for (const task of selected) {
    const found = existing.find((issue) => issue.title.startsWith(`${task.id}:`));
    if (found) {
      console.log(`${task.id} already exists: ${found.url}`);
      continue;
    }
    const labels = (backlog.issues.labels[task.id] ?? []).flatMap((label) => ['--label', label]);
    const output = change(
      'gh',
      [
        'issue',
        'create',
        '--repo',
        fullName,
        '--title',
        issueTitle(task),
        '--body-file',
        '-',
        ...labels,
      ],
      issueBody(task),
    );
    const url = /https:\/\/\S+/.exec(output)?.[0] ?? `<url of ${task.id}>`;
    change('gh', ['project', 'item-add', number, '--owner', owner, '--url', url]);
    const status = backlog.issues.initialStatus[String(task.sprint)] ?? 'Backlog';
    change('gh', [
      'project',
      'item-edit',
      number,
      '--owner',
      owner,
      '--url',
      url,
      '--field',
      'Status',
      '--value',
      status,
    ]);
    created++;
  }
  console.log(
    `${created} issue(s) ${dryRun ? 'would be created' : 'created'}, ${selected.length - created} already existed.`,
  );
}

function checkCodeOwners(): void {
  const codeowners = readFileSync('.github/CODEOWNERS', 'utf8');
  if (codeowners.includes('@REPLACE_WITH_GITHUB_USERNAME')) {
    console.warn(
      `Reminder: .github/CODEOWNERS still has the placeholder owner. Replace it with @${owner} and commit it on the working branch.`,
    );
  }
}

function checkAuth(selected: Step[]): void {
  let status: string;
  try {
    status = execFileSync('gh', ['auth', 'status', '--hostname', 'github.com'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    fail('gh is not logged in. Run: gh auth login --scopes project,workflow');
  }
  const needsProject = selected.includes('project') || selected.includes('issues');
  const scopes = /Token scopes:(.*)/.exec(status)?.[1];
  if (needsProject && scopes !== undefined && !scopes.includes("'project'")) {
    fail('The gh token lacks the "project" scope. Run: gh auth refresh --scopes project,workflow');
  }
}

function resolveOwner(): string {
  const login =
    values.owner ?? (dryRun ? '<owner>' : read('gh', ['api', 'user', '--jq', '.login']));
  if (!login) {
    fail('Could not read the GitHub login. Run: gh auth login --scopes project,workflow');
  }
  return login;
}

function parseSteps(only: string | undefined): Step[] {
  if (only === undefined) return [...STEPS];
  const requested = only.split(',').map((step) => step.trim());
  const unknown = requested.filter((step) => !(STEPS as readonly string[]).includes(step));
  if (unknown.length > 0) {
    fail(`Unknown step(s): ${unknown.join(', ')}. Steps: ${STEPS.join(', ')}`);
  }
  return STEPS.filter((step) => requested.includes(step));
}

/** Read-only command. Returns undefined when it fails (for example "not found"). Skipped in dry-run. */
function read(file: string, args: string[]): string | undefined {
  if (dryRun) return undefined;
  try {
    return execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch {
    return undefined;
  }
}

/** Command that changes something on GitHub or in git. Printed and skipped in dry-run. */
function change(file: string, args: string[], input?: string): string {
  const shown = [
    file,
    ...args.map((arg) => (/^[\w@:./=,<>-]+$/.test(arg) ? arg : JSON.stringify(arg))),
  ].join(' ');
  const stdin = input === undefined ? '' : `   (stdin: ${input.split('\n').length} line(s))`;
  console.log(`${dryRun ? '[dry-run] ' : ''}$ ${shown}${stdin}`);
  if (dryRun) return '';
  return execFileSync(file, args, {
    encoding: 'utf8',
    input,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'],
  }).trim();
}

function section(name: Step): void {
  console.log(`\n== ${name}`);
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
