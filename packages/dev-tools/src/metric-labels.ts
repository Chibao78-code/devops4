// GD-5 action item (plan 8.2, S6-09): metric definitions must not declare a label that holds an id,
// personal data or free text (architecture.md 7.1, docs/telemetry-policy.md). One customer_ref as
// a label is one more set of series per customer: the release of game day GD-5 added user_id to
// http_server_request_duration_seconds and the api went over its sample_limit.
// Every metric of the services is declared with `labelNames: [...]` (prom-client), so the check
// reads those arrays in the source.

/** Label names that are never allowed on a metric (the same list as the QA exposition check). */
export const FORBIDDEN_METRIC_LABELS: readonly string[] = [
  'user_id',
  'customer_ref',
  'order_id',
  'request_id',
  'product_id',
  'session_id',
  'email',
  'phone',
  'url',
  'path',
  'error',
  'message',
  'ip',
  'client_ip',
  'username',
];

export interface LabelAllowance {
  file: string;
  label: string;
  /** Why this one place may break the rule; shown by the check. */
  reason: string;
}

/**
 * The only exceptions. The GD-5 game day image needs the forbidden label on purpose: it is built
 * only by .github/workflows/chaos-image.yml with CHAOS_VARIANT=cardinality and acts only with
 * CHAOS_ENABLED=true outside production. Remove the entry together with the variant.
 */
export const LABEL_ALLOWANCES: readonly LabelAllowance[] = [
  {
    file: 'apps/api/src/chaos-variant.ts',
    label: 'user_id',
    reason: 'GD-5 game day image only (CHAOS_VARIANT=cardinality, chaos-image.yml)',
  },
];

export interface LabelProblem {
  file: string;
  line: number;
  label: string;
}

/** The source files whose metric definitions are checked: service and package code, not tests. */
export function isMetricSource(path: string): boolean {
  return /^(apps|packages)\/[^/]+\/src\/.+\.(ts|tsx|js|mjs)$/.test(path);
}

/** Forbidden label names declared in the `labelNames` arrays of `text`, with their line numbers. */
export function findForbiddenLabels(
  file: string,
  text: string,
  forbidden: readonly string[] = FORBIDDEN_METRIC_LABELS,
): LabelProblem[] {
  const problems: LabelProblem[] = [];
  for (const match of text.matchAll(/labelNames\s*:\s*\[([^\]]*)\]/g)) {
    const start = match.index + match[0].indexOf('[');
    for (const name of (match[1] ?? '').matchAll(/(['"`])([^'"`]+)\1/g)) {
      const label = name[2] ?? '';
      if (!forbidden.includes(label)) continue;
      const offset = start + 1 + (name.index ?? 0);
      problems.push({ file, line: text.slice(0, offset).split('\n').length, label });
    }
  }
  return problems;
}

/** Problems that no allowance covers. */
export function unallowed(
  problems: readonly LabelProblem[],
  allowances: readonly LabelAllowance[] = LABEL_ALLOWANCES,
): LabelProblem[] {
  return problems.filter(
    (problem) => !allowances.some((a) => a.file === problem.file && a.label === problem.label),
  );
}
