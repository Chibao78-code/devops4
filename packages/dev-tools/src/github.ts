// Pure helpers for the GitHub bootstrap (plan S0-01, S0-02). No network calls here.
import type { PlanTask } from './plan-tasks.ts';

export interface StatusOption {
  name: string;
  color: string;
  description: string;
}

export interface LabelSpec {
  name: string;
  color: string;
  description: string;
}

export interface Backlog {
  repo: { name: string; description: string };
  project: { title: string; statuses: StatusOption[] };
  labels: LabelSpec[];
  issues: {
    sprints: number[];
    initialStatus: Record<string, string>;
    labels: Record<string, string[]>;
  };
}

export interface ExistingOption {
  id: string;
  name: string;
}

const PROJECT_COLORS = new Set([
  'GRAY',
  'BLUE',
  'GREEN',
  'YELLOW',
  'ORANGE',
  'RED',
  'PINK',
  'PURPLE',
]);
const TITLE_LIMIT = 120;

export const DEFINITION_OF_DONE = [
  'Code có test, CI pass',
  'Code mới có metrics và log theo architecture.md mục 7',
  'Dashboard và alert được cập nhật nếu cần; alert mới có runbook',
  'Tài liệu được cập nhật; quyết định kiến trúc mới có ADR',
  'Không có secret trong code hay lịch sử Git',
];

export const UPDATE_STATUS_FIELD_MUTATION = `mutation($input: UpdateProjectV2FieldInput!) {
  updateProjectV2Field(input: $input) {
    projectV2Field { ... on ProjectV2SingleSelectField { id name options { id name } } }
  }
}`;

/** Everything wrong with backlog.json compared with the tasks in plan.md. Empty means valid. */
export function backlogProblems(backlog: Backlog, tasks: PlanTask[]): string[] {
  const problems: string[] = [];
  const labelNames = new Set(backlog.labels.map((label) => label.name));
  const statusNames = new Set(backlog.project.statuses.map((status) => status.name));

  for (const label of backlog.labels) {
    if (!/^[0-9a-f]{6}$/.test(label.color)) {
      problems.push(`label ${label.name}: color must be 6 lowercase hex digits`);
    }
  }
  for (const status of backlog.project.statuses) {
    if (!PROJECT_COLORS.has(status.color)) {
      problems.push(`status ${status.name}: unknown color ${status.color}`);
    }
  }

  const selected = tasks.filter((task) => backlog.issues.sprints.includes(task.sprint));
  for (const sprint of backlog.issues.sprints) {
    const status = backlog.issues.initialStatus[String(sprint)];
    if (status === undefined || !statusNames.has(status)) {
      problems.push(`sprint ${sprint}: initial status must be one of the project statuses`);
    }
    if (!selected.some((task) => task.sprint === sprint)) {
      problems.push(`sprint ${sprint}: no tasks found in plan.md`);
    }
  }
  for (const task of selected) {
    const labels = backlog.issues.labels[task.id];
    if (!labels || labels.length === 0) {
      problems.push(`${task.id}: no labels in backlog.json`);
      continue;
    }
    for (const label of labels) {
      if (!labelNames.has(label)) {
        problems.push(`${task.id}: label ${label} is not defined`);
      }
    }
    for (const prefix of ['area:', 'type:', 'prio:']) {
      if (!labels.some((label) => label.startsWith(prefix))) {
        problems.push(`${task.id}: needs a ${prefix}* label`);
      }
    }
  }
  const selectedIds = new Set(selected.map((task) => task.id));
  for (const id of Object.keys(backlog.issues.labels)) {
    if (!selectedIds.has(id)) {
      problems.push(`${id}: has labels but is not a task of the selected sprints`);
    }
  }
  return problems;
}

/** Job names of a GitHub Actions workflow (the `name:` of each job), in file order. */
export function ciJobNames(workflowYaml: string): string[] {
  const names: string[] = [];
  let inJobs = false;
  for (const line of workflowYaml.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      inJobs = /^jobs:\s*$/.test(line);
      continue;
    }
    const match = inJobs ? /^ {4}name:\s*["']?([^"'#]+?)["']?\s*$/.exec(line) : null;
    if (match?.[1]) {
      names.push(match[1]);
    }
  }
  return names;
}

/** Body for PUT /repos/{owner}/{repo}/branches/main/protection. Nobody, admins included, pushes to main directly. */
export function protectionPayload(requiredChecks: string[]): Record<string, unknown> {
  return {
    required_status_checks: { strict: true, contexts: requiredChecks },
    enforce_admins: true,
    // A pull request is required; 0 approvals because the repo has a single author.
    required_pull_request_reviews: {
      dismiss_stale_reviews: false,
      require_code_owner_reviews: false,
      required_approving_review_count: 0,
    },
    restrictions: null,
    required_linear_history: true,
    allow_force_pushes: false,
    allow_deletions: false,
    required_conversation_resolution: true,
  };
}

export function issueTitle(task: PlanTask): string {
  const title = `${task.id}: ${task.task}`;
  return title.length <= TITLE_LIMIT ? title : `${title.slice(0, TITLE_LIMIT - 1).trimEnd()}…`;
}

export function issueBody(task: PlanTask): string {
  return [
    '## Mô tả',
    '',
    task.task,
    '',
    '## Acceptance criteria',
    '',
    `- [ ] ${task.acceptance}`,
    '',
    '## Definition of Done (plan.md mục 2.5)',
    '',
    ...DEFINITION_OF_DONE.map((item) => `- [ ] ${item}`),
    '',
    `Nguồn: docs/plan.md, Sprint ${task.sprint}, ${task.id}.`,
    '',
  ].join('\n');
}

export function sameStatusNames(current: ExistingOption[], desired: StatusOption[]): boolean {
  return (
    current.length === desired.length &&
    current.every((option, index) => option.name === desired[index]?.name)
  );
}

/** Input for updateProjectV2Field. Keeps the id of options whose name already exists (case-insensitive). */
export function statusFieldInput(
  fieldId: string,
  current: ExistingOption[],
  desired: StatusOption[],
): Record<string, unknown> {
  return {
    fieldId,
    singleSelectOptions: desired.map((status) => {
      const existing = current.find(
        (option) => option.name.toLowerCase() === status.name.toLowerCase(),
      );
      return existing ? { id: existing.id, ...status } : { ...status };
    }),
  };
}
