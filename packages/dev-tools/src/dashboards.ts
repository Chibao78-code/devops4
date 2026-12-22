// Checks for the Grafana dashboards in Git (plan S2-04, S2-05; CI observability.yml):
// valid JSON, the provisioned datasource uid everywhere, unique panel ids, defined variables, and
// every metric of every query defined somewhere: in the services' source, by a recording rule, or in
// observability/external-metrics.json (exporters, Prometheus, Grafana, Caddy, Node.js defaults).
// The same metric check runs over the expressions of the recording rules. Queries of a Loki datasource
// are LogQL: their stream selectors may use the stream labels only (S3-03), and links between
// dashboards must point to a dashboard and variables that exist (S3-06).
import { STREAM_LABELS } from './loki-streams.ts';

export interface Problem {
  file: string;
  where: string;
  message: string;
}

/** A query found in a dashboard or a rule file, with where it was found. */
export interface FoundQuery {
  where: string;
  expr: string;
  /** LogQL for a Loki datasource; PromQL when absent. */
  language?: 'logql';
  /** The datasource uid of a LogQL query (the live check sends it there). */
  datasourceUid?: string;
}

const KEYWORDS = new Set([
  'and',
  'or',
  'unless',
  'by',
  'without',
  'on',
  'ignoring',
  'group_left',
  'group_right',
  'bool',
  'offset',
  'atan2',
  'inf',
  'nan',
]);

/**
 * Metric names used by a PromQL expression: identifiers that are not functions, aggregations,
 * keywords, label names, durations or numbers. Grafana variables count as values. Not a full parser:
 * enough for the expressions dashboards and recording rules use, and tested on them.
 */
export function promqlMetricNames(expr: string): string[] {
  const names = new Set<string>();
  // __name__="x" inside a selector is a metric name too (before strings are blanked).
  for (const match of expr.matchAll(/__name__\s*=\s*"([^"]+)"/g)) {
    if (match[1] !== undefined) names.add(match[1]);
  }
  let s = expr
    // Grafana variables: ${var}, ${var:format}, $var, [[var]].
    .replace(/\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|\[\[[^\]]*\]\]/g, ' 0 ')
    .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`/g, '""')
    .replace(/#[^\n]*/g, ' ')
    .replace(/\{[^{}]*\}/g, ' ')
    .replace(/\[[^[\]]*\]/g, ' ')
    .replace(/\b(by|without|on|ignoring|group_left|group_right)\s*\([^()]*\)/g, ' $1 ')
    .replace(/(^|[^A-Za-z0-9_:])\d[A-Za-z0-9_.]*(?:[eE][+-]?\d+)?/g, '$1 ');
  s = ` ${s} `;
  for (const match of s.matchAll(/[A-Za-z_:][A-Za-z0-9_:]*/g)) {
    const word = match[0];
    if (KEYWORDS.has(word.toLowerCase())) continue;
    const rest = s.slice((match.index ?? 0) + word.length);
    // A function or an aggregation: followed by "(" or by "by"/"without" (sum by (x) (...)).
    if (/^\s*\(/.test(rest) || /^\s+(by|without)\b/.test(rest)) continue;
    names.add(word);
  }
  return [...names];
}

/** `$name` and `${name}` references of an expression (Grafana variables). */
export function variableReferences(expr: string): string[] {
  const refs = new Set<string>();
  for (const match of expr.matchAll(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::[^}]*)?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
  )) {
    const name = match[1] ?? match[2];
    if (name !== undefined) refs.add(name);
  }
  return [...refs];
}

/** Variables Grafana defines itself. */
const GLOBAL_VARIABLES = /^__/;
const PANELS_WITHOUT_QUERY = new Set(['text', 'annolist']);

/**
 * The PromQL of a Prometheus query variable: `label_values(selector, label)` checks the selector,
 * `query_result(expr)` the expression; `label_values(label)`, `label_names()` and `metrics(regex)`
 * use no metric. The query may be a string or Grafana's object form `{ query: "..." }`.
 */
export function variableQueryExpr(query: unknown): string | undefined {
  const text =
    typeof query === 'string'
      ? query
      : typeof query === 'object' && query !== null && 'query' in query
        ? query.query
        : undefined;
  if (typeof text !== 'string') return undefined;
  const trimmed = text.trim();
  const labelValues = /^label_values\((.*),\s*[A-Za-z_][A-Za-z0-9_]*\s*\)$/s.exec(trimmed);
  if (labelValues?.[1] !== undefined) return labelValues[1];
  if (
    /^(label_values\(\s*[A-Za-z_][A-Za-z0-9_]*\s*\)|label_names\(.*\)|metrics\(.*\))$/s.test(
      trimmed,
    )
  ) {
    return undefined;
  }
  const result = /^query_result\((.*)\)$/s.exec(trimmed);
  if (result?.[1] !== undefined) return result[1];
  return trimmed;
}

/** Metric names defined in TypeScript source: `new Counter|Gauge|Histogram|Summary({ name: '...' })`. */
export function sourceMetricNames(text: string): string[] {
  const names: string[] = [];
  const pattern =
    /new\s+(Counter|Gauge|Histogram|Summary)\s*(?:<[^>]*>)?\s*\(\s*\{\s*name:\s*['"]([A-Za-z_:][A-Za-z0-9_:]*)['"]/g;
  for (const match of text.matchAll(pattern)) {
    const [, type, name] = match;
    if (name === undefined) continue;
    // A classic histogram has only _bucket, _sum and _count series: the bare name matches nothing.
    if (type === 'Histogram') names.push(`${name}_bucket`, `${name}_sum`, `${name}_count`);
    else if (type === 'Summary') names.push(name, `${name}_sum`, `${name}_count`);
    else names.push(name);
  }
  return names;
}

/** The PromQL expressions of a rule file and the names its recording rules define. */
export function ruleFile(text: string): { records: string[]; queries: FoundQuery[] } {
  const lines = text.split(/\r?\n/);
  const records: string[] = [];
  const queries: FoundQuery[] = [];
  let rule = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const head = /^\s*-?\s*(record|alert):\s*['"]?([^'"\s#]+)/.exec(line);
    if (head?.[2] !== undefined) {
      rule = `${head[1]} ${head[2]}`;
      if (head[1] === 'record') records.push(head[2]);
      continue;
    }
    const expr = /^(\s*)expr:\s*(.*)$/.exec(line);
    if (expr?.[1] === undefined || expr[2] === undefined) continue;
    const value = expr[2].trim();
    if (/^[|>][-+]?$/.test(value)) {
      const body: string[] = [];
      while (i + 1 < lines.length) {
        const next = lines[i + 1] ?? '';
        if (next.trim() !== '' && next.search(/\S/) <= expr[1].length) break;
        body.push(next);
        i++;
      }
      queries.push({ where: `${rule} (line ${i + 1 - body.length})`, expr: body.join('\n') });
    } else {
      queries.push({
        where: `${rule} (line ${i + 1})`,
        expr: value.replace(/^(['"])(.*)\1$/, '$2'),
      });
    }
  }
  return { records, queries };
}

/** Datasource uids declared in a Grafana datasource provisioning file. */
export function provisionedDatasourceUids(text: string): string[] {
  return [...text.matchAll(/^\s*uid:\s*['"]?([A-Za-z0-9_.-]+)/gm)].flatMap((m) =>
    m[1] === undefined ? [] : [m[1]],
  );
}

/** The uid and type of each datasource of a provisioning file (one `- name:` item each). */
export function provisionedDatasources(text: string): { uid: string; type?: string }[] {
  return text
    .split(/^\s*-\s+(?=\w+:)/m)
    .slice(1)
    .flatMap((item) => {
      const uid = /^\s*uid:\s*['"]?([A-Za-z0-9_.-]+)/m.exec(item)?.[1];
      const type = /^\s*type:\s*['"]?([A-Za-z0-9_.-]+)/m.exec(item)?.[1];
      return uid === undefined ? [] : [type === undefined ? { uid } : { uid, type }];
    });
}

/**
 * Problems of a LogQL query: a stream selector may match only the stream labels of plan S3-02
 * (env, service, container). Ids are structured metadata, filtered after the selector
 * (`| request_id="..."`), never selected as labels (S3-03). `{{...}}` templates are not selectors.
 */
export function logqlProblems(expr: string): string[] {
  const problems: string[] = [];
  // Grafana variables such as `${service:regex}` hold braces too: take them out first.
  const text = expr.replace(/\$\{[^{}]*\}/g, 'X');
  const selectors = [...text.matchAll(/(?<!\{)\{([^{}]*)\}(?!\})/g)].map((m) => m[1] ?? '');
  if (selectors.length === 0) problems.push('no stream selector {...}');
  for (const selector of selectors) {
    const names = [...selector.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*(?:=~|!~|!=|=)/g)].map(
      (m) => m[1] ?? '',
    );
    if (names.length === 0) problems.push(`stream selector {${selector}} matches no label`);
    for (const name of names) {
      if (!(STREAM_LABELS as readonly string[]).includes(name)) {
        problems.push(
          `stream selector uses "${name}", not a stream label (${STREAM_LABELS.join(', ')}); ` +
            `filter it after the selector`,
        );
      }
    }
  }
  return problems;
}

/** Every `url` of a `links` list in a dashboard: dashboard links, panel links, data links. */
export function linkUrls(value: unknown, where = 'dashboard'): { where: string; url: string }[] {
  const found: { where: string; url: string }[] = [];
  const visit = (node: unknown, path: string) => {
    if (Array.isArray(node)) {
      node.forEach((child, i) => visit(child, `${path}[${i}]`));
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    for (const [key, child] of Object.entries(node)) {
      if (key === 'links' && Array.isArray(child)) {
        child.forEach((link: unknown, i) => {
          const url = (link as { url?: unknown } | null)?.url;
          if (typeof url === 'string') found.push({ where: `${path}.links[${i}]`, url });
        });
      }
      visit(child, `${path}.${key}`);
    }
  };
  visit(value, where);
  return found;
}

/**
 * Links between dashboards (`/d/<uid>/...?var-<name>=...`): the uid must be one of these dashboards
 * and each var-<name> a variable of the target, else the link opens nothing or ignores the filter.
 */
export function dashboardLinkProblems(dashboards: { file: string; text: string }[]): Problem[] {
  const parsed = dashboards.flatMap(({ file, text }) => {
    try {
      return [{ file, dashboard: JSON.parse(text) as Dashboard }];
    } catch {
      return [];
    }
  });
  const variablesByUid = new Map<string, Set<string>>();
  for (const { dashboard } of parsed) {
    if (typeof dashboard.uid !== 'string') continue;
    const list = Array.isArray(dashboard.templating?.list) ? dashboard.templating.list : [];
    variablesByUid.set(
      dashboard.uid,
      new Set(
        (list as { name?: unknown }[]).flatMap((v) => (typeof v.name === 'string' ? [v.name] : [])),
      ),
    );
  }
  const problems: Problem[] = [];
  for (const { file, dashboard } of parsed) {
    for (const { where, url } of linkUrls(dashboard)) {
      const match = /^\/d\/([^/?#]+)[^?#]*(?:\?([^#]*))?/.exec(url);
      if (match?.[1] === undefined) continue;
      const target = variablesByUid.get(match[1]);
      if (target === undefined) {
        problems.push({
          file,
          where,
          message: `link to dashboard uid "${match[1]}", which is not in Git`,
        });
        continue;
      }
      for (const param of (match[2] ?? '').split('&')) {
        const name = /^var-([^=]+)=/.exec(param)?.[1];
        if (name !== undefined && !target.has(name)) {
          problems.push({
            file,
            where,
            message: `link sets var-${name}, not a variable of "${match[1]}"`,
          });
        }
      }
    }
  }
  return problems;
}

interface Panel {
  id?: unknown;
  type?: unknown;
  title?: unknown;
  datasource?: unknown;
  targets?: unknown;
  panels?: unknown;
}

/** Every panel, rows and the panels inside collapsed rows included. */
export function allPanels(dashboard: { panels?: unknown }): Panel[] {
  const out: Panel[] = [];
  const visit = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const panel of list as Panel[]) {
      out.push(panel);
      visit(panel.panels);
    }
  };
  visit(dashboard.panels);
  return out;
}

export interface CheckContext {
  datasourceUids: Set<string>;
  knownMetrics: Set<string>;
  /** The provisioned datasources of type loki (a subset of datasourceUids): their queries are LogQL. */
  lokiUids?: Set<string>;
}

interface Dashboard {
  uid?: unknown;
  title?: unknown;
  panels?: unknown;
  templating?: { list?: unknown };
  annotations?: { list?: unknown };
  __inputs?: unknown;
}

function describeDatasource(value: unknown): string {
  return JSON.stringify(value) ?? 'undefined';
}

/** Problems of one dashboard file, and the queries it runs (for the live check). */
export function checkDashboard(
  file: string,
  text: string,
  context: CheckContext,
): { problems: Problem[]; uid?: string; title?: string; queries: FoundQuery[] } {
  const problems: Problem[] = [];
  const queries: FoundQuery[] = [];
  const problem = (where: string, message: string) => problems.push({ file, where, message });

  let dashboard: Dashboard;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      problem('dashboard', 'the file must be one JSON object');
      return { problems, queries };
    }
    dashboard = parsed;
  } catch (err) {
    problem('dashboard', `invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
    return { problems, queries };
  }

  const uid = typeof dashboard.uid === 'string' ? dashboard.uid : undefined;
  const title = typeof dashboard.title === 'string' ? dashboard.title : undefined;
  if (uid === undefined || !/^[A-Za-z0-9_-]{1,40}$/.test(uid)) {
    problem('dashboard', 'uid must be 1 to 40 letters, digits, - or _ (provisioning keys on it)');
  }
  if (title === undefined || title.trim() === '') problem('dashboard', 'title is missing');
  if (dashboard.__inputs !== undefined) {
    problem('dashboard', '__inputs (an export "for sharing externally") cannot be provisioned');
  }

  const checkDatasource = (where: string, value: unknown, required: boolean) => {
    if (value === undefined || value === null) {
      if (required) problem(where, 'no datasource: set { "type": "prometheus", "uid": ... }');
      return;
    }
    const uidValue = typeof value === 'object' ? (value as { uid?: unknown }).uid : undefined;
    if (typeof uidValue !== 'string' || !context.datasourceUids.has(uidValue)) {
      problem(
        where,
        `datasource ${describeDatasource(value)} is not a provisioned one (${[...context.datasourceUids].join(', ')})`,
      );
    }
  };

  const variables = new Set<string>();
  const templating = Array.isArray(dashboard.templating?.list) ? dashboard.templating.list : [];
  for (const variable of templating as { name?: unknown; type?: unknown }[]) {
    if (typeof variable.name === 'string') variables.add(variable.name);
  }

  const checkQuery = (where: string, expr: string) => {
    queries.push({ where, expr });
    for (const name of promqlMetricNames(expr)) {
      if (!context.knownMetrics.has(name)) {
        problem(where, `unknown metric or recording rule "${name}"`);
      }
    }
    checkVariables(where, expr);
  };

  const checkVariables = (where: string, expr: string) => {
    for (const ref of variableReferences(expr)) {
      if (!variables.has(ref) && !GLOBAL_VARIABLES.test(ref)) {
        problem(where, `variable $${ref} is not defined in templating`);
      }
    }
  };

  const lokiUid = (value: unknown): string | undefined => {
    const uidValue =
      typeof value === 'object' && value !== null ? (value as { uid?: unknown }).uid : undefined;
    return typeof uidValue === 'string' && context.lokiUids?.has(uidValue) === true
      ? uidValue
      : undefined;
  };

  const checkLogQuery = (where: string, expr: string, datasourceUid: string) => {
    queries.push({ where, expr, language: 'logql', datasourceUid });
    for (const message of logqlProblems(expr)) problem(where, message);
    checkVariables(where, expr);
  };

  for (const variable of templating as {
    name?: unknown;
    type?: unknown;
    datasource?: unknown;
    query?: unknown;
  }[]) {
    if (variable.type !== 'query') continue;
    const where = `variable ${String(variable.name)}`;
    checkDatasource(where, variable.datasource, true);
    const loki = lokiUid(variable.datasource);
    if (loki !== undefined) {
      // Grafana's Loki variable: { label, stream, type }; the stream selector is LogQL.
      const stream = (variable.query as { stream?: unknown } | undefined)?.stream;
      if (typeof stream === 'string' && stream.trim() !== '') {
        for (const message of logqlProblems(stream)) problem(where, message);
        checkVariables(where, stream);
      }
      continue;
    }
    const expr = variableQueryExpr(variable.query);
    if (expr !== undefined) checkQuery(where, expr);
  }

  const annotations = Array.isArray(dashboard.annotations?.list) ? dashboard.annotations.list : [];
  for (const annotation of annotations as {
    name?: unknown;
    builtIn?: unknown;
    datasource?: unknown;
    expr?: unknown;
    target?: { expr?: unknown };
  }[]) {
    // Grafana's own "Annotations & Alerts" of an exported dashboard queries no datasource.
    if (annotation.builtIn === 1) continue;
    const where = `annotation ${String(annotation.name)}`;
    checkDatasource(where, annotation.datasource, true);
    const expr = annotation.target?.expr ?? annotation.expr;
    if (typeof expr === 'string' && expr.trim() !== '') checkQuery(where, expr);
    else problem(where, 'no query');
  }

  const ids = new Map<number, string>();
  for (const panel of allPanels(dashboard)) {
    const title = typeof panel.title === 'string' ? panel.title : '';
    const name = `panel ${String(panel.id)} "${title}"`;
    if (typeof panel.id !== 'number' || !Number.isInteger(panel.id)) {
      problem(name, 'panel id must be an integer');
    } else if (ids.has(panel.id)) {
      problem(name, `panel id ${panel.id} is also used by ${ids.get(panel.id)}`);
    } else {
      ids.set(panel.id, name);
    }
    if (panel.type === 'row') continue;
    const targets = Array.isArray(panel.targets)
      ? (panel.targets as Record<string, unknown>[])
      : [];
    // text and annolist (Grafana's own annotation store) have no query by design.
    if (targets.length === 0 && !PANELS_WITHOUT_QUERY.has(String(panel.type))) {
      problem(name, 'no query');
    }
    if (targets.length > 0) checkDatasource(name, panel.datasource, true);
    const refIds = new Set<string>();
    for (const target of targets) {
      const where = `${name} ${String(target.refId)}`;
      if (typeof target.refId !== 'string' || refIds.has(target.refId)) {
        problem(where, 'refId must be set and unique in the panel');
      } else {
        refIds.add(target.refId);
      }
      checkDatasource(where, target.datasource, false);
      const loki = lokiUid(target.datasource ?? panel.datasource);
      if (typeof target.expr === 'string' && target.expr.trim() !== '') {
        if (loki !== undefined) checkLogQuery(where, target.expr, loki);
        else checkQuery(where, target.expr);
      } else problem(where, 'no expr');
    }
  }
  return { problems, uid, title, queries };
}

/** Problems across dashboards: uids and titles must be unique (provisioning keys on the uid). */
export function duplicateProblems(
  dashboards: { file: string; uid?: string; title?: string }[],
): Problem[] {
  const problems: Problem[] = [];
  for (const key of ['uid', 'title'] as const) {
    const seen = new Map<string, string>();
    for (const dashboard of dashboards) {
      const value = dashboard[key];
      if (value === undefined) continue;
      const other = seen.get(value);
      if (other !== undefined) {
        problems.push({
          file: dashboard.file,
          where: 'dashboard',
          message: `${key} "${value}" is also used by ${other}`,
        });
      } else {
        seen.set(value, dashboard.file);
      }
    }
  }
  return problems;
}

/** Replaces Grafana variables with values, so a query can run outside Grafana (live check). */
export function substituteVariables(expr: string, values: Map<string, string>): string {
  return expr.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::[^}]*)?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
    (whole, braced: string | undefined, plain: string | undefined) => {
      const name = braced ?? plain ?? '';
      return values.get(name) ?? whole;
    },
  );
}

/** True when a Grafana /api/ds/query frame list holds at least one number that is not null. */
export function framesHaveData(frames: unknown): boolean {
  if (!Array.isArray(frames)) return false;
  return frames.some((frame: { data?: { values?: unknown } }) => {
    const values = frame.data?.values;
    if (!Array.isArray(values) || values.length < 2) return false;
    return values
      .slice(1)
      .some((column) => Array.isArray(column) && column.some((v) => typeof v === 'number'));
  });
}
