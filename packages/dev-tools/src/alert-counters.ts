// Counters that alerts depend on must exist from the start of a process (TL decision D58, BUG-007).
// Prometheus reads the first sample of a new series as its starting value, so increase() and rate()
// miss the first burst of events when a labelled counter is only created by its first inc(). This
// finds every flashmart_ counter (`_total`, and the `_count` of a histogram) that an alert reads,
// directly or through recording rules, with the label values the expressions select, and checks a
// /metrics exposition taken right after start against that list.

import { isYamlMap, parseYamlSubset, type YamlValue } from './yaml-subset.ts';

/** Counter name to label name to the label values that must be exported (empty: any series). */
export type CounterUses = Map<string, Map<string, Set<string>>>;

interface RuleExpressions {
  alerts: { name: string; expr: string }[];
  records: Map<string, string[]>;
}

const COUNTER = /^flashmart_[a-z0-9_]+_(total|count)$/;
// A metric or rule name, optionally followed by its label matchers.
const SELECTOR = /([a-zA-Z_:][a-zA-Z0-9_:]*)\s*(\{[^}]*\})?/g;
const MATCHER = /([a-zA-Z_][a-zA-Z0-9_]*)\s*(=~|!~|!=|=)\s*"([^"]*)"/g;
const PLAIN_ALTERNATIVES = /^[a-zA-Z0-9_]+(\|[a-zA-Z0-9_]+)*$/;
const GROUPING = /\b(?:by|on)\s*\(([^)]*)\)/g;
// Target labels come from the scrape configuration (relabeling), not from the process.
const TARGET_LABELS = new Set(['env', 'service', 'job', 'instance']);

function list(value: YamlValue | undefined): YamlValue[] {
  return Array.isArray(value) ? value : [];
}

/** The alert and recording rule expressions of rule files. */
export function ruleExpressions(texts: string[]): RuleExpressions {
  const out: RuleExpressions = { alerts: [], records: new Map() };
  for (const text of texts) {
    const doc = parseYamlSubset(text);
    for (const group of list(isYamlMap(doc) ? doc['groups'] : undefined)) {
      if (!isYamlMap(group)) continue;
      for (const rule of list(group['rules'])) {
        if (!isYamlMap(rule) || typeof rule['expr'] !== 'string') continue;
        if (typeof rule['alert'] === 'string') {
          out.alerts.push({ name: rule['alert'], expr: rule['expr'] });
        } else if (typeof rule['record'] === 'string') {
          const exprs = out.records.get(rule['record']) ?? [];
          exprs.push(rule['expr']);
          out.records.set(rule['record'], exprs);
        }
      }
    }
  }
  return out;
}

/**
 * Label values selected by `{...}`: `label="v"` gives v, `label=~"a|b"` gives a and b when the
 * regular expression is a plain list of alternatives. Negative and other matchers select nothing
 * that must exist.
 */
export function selectedValues(matchers: string | undefined): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  if (!matchers) return out;
  for (const [, label, op, value] of matchers.matchAll(MATCHER)) {
    if (!label || value === undefined || value === '' || TARGET_LABELS.has(label)) continue;
    if (op === '=' || (op === '=~' && PLAIN_ALTERNATIVES.test(value))) {
      const values = out.get(label) ?? new Set<string>();
      for (const item of value.split('|')) values.add(item);
      out.set(label, values);
    }
  }
  return out;
}

function addUse(uses: CounterUses, name: string, selected: Map<string, Set<string>>): void {
  const labels = uses.get(name) ?? new Map<string, Set<string>>();
  for (const [label, values] of selected) {
    const known = labels.get(label) ?? new Set<string>();
    for (const value of values) known.add(value);
    labels.set(label, known);
  }
  uses.set(name, labels);
}

function merge(a: Map<string, Set<string>>, b: Map<string, Set<string>>): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const source of [a, b]) {
    for (const [label, values] of source)
      out.set(label, new Set([...(out.get(label) ?? []), ...values]));
  }
  return out;
}

/**
 * The counters read by alerts. A matcher on a recording rule (for example
 * `env_result:flashmart_payment_callbacks:rate5m{result="duplicate"}`) is passed down to the counters
 * of that rule when the rule groups by that label (the label then comes from the counter; a label
 * the rule adds itself, like `slo`, is not passed down).
 */
export function alertCounterUses(ruleTexts: string[]): CounterUses {
  const { alerts, records } = ruleExpressions(ruleTexts);
  const uses: CounterUses = new Map();
  const visit = (expr: string, inherited: Map<string, Set<string>>, seen: Set<string>) => {
    for (const [, name, matchers] of expr.matchAll(SELECTOR)) {
      if (!name) continue;
      const selected = merge(inherited, selectedValues(matchers));
      if (COUNTER.test(name)) addUse(uses, name, selected);
      const recorded = records.get(name);
      if (recorded && !seen.has(name)) {
        for (const inner of recorded) visit(inner, kept(selected, inner), new Set([...seen, name]));
      }
    }
  };
  for (const alert of alerts) visit(alert.expr, new Map(), new Set());
  return uses;
}

function kept(selected: Map<string, Set<string>>, expr: string): Map<string, Set<string>> {
  const grouped = new Set<string>();
  for (const [, labels] of expr.matchAll(GROUPING)) {
    for (const label of (labels ?? '').split(',')) grouped.add(label.trim());
  }
  return new Map([...selected].filter(([label]) => grouped.has(label)));
}

/** Series of an exposition: metric name to the label sets of its samples. */
export function exposedSeries(exposition: string): Map<string, Record<string, string>[]> {
  const out = new Map<string, Record<string, string>[]>();
  for (const line of exposition.split('\n')) {
    const match = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(.*)\})?\s/.exec(line);
    if (!match?.[1]) continue;
    const labels: Record<string, string> = {};
    for (const [, label, value] of (match[3] ?? '').matchAll(
      /([a-zA-Z_][a-zA-Z0-9_]*)="([^"]*)"/g,
    )) {
      if (label && value !== undefined) labels[label] = value;
    }
    const series = out.get(match[1]) ?? [];
    series.push(labels);
    out.set(match[1], series);
  }
  return out;
}

/**
 * Problems of an exposition taken right after start: a counter an alert reads is not exported, or a
 * label value the alert selects, or one of `declared` (the fixed label values of the code), has no
 * series yet.
 */
export function startupProblems(
  uses: CounterUses,
  exposition: string,
  declared: Record<string, Record<string, readonly string[]>> = {},
): string[] {
  const series = exposedSeries(exposition);
  const problems: string[] = [];
  const names = new Set([...uses.keys(), ...Object.keys(declared)]);
  for (const name of [...names].sort()) {
    const samples = series.get(name) ?? [];
    if (samples.length === 0) {
      problems.push(`${name} is not exported at start`);
      continue;
    }
    const wanted = new Map(uses.get(name) ?? []);
    for (const [label, values] of Object.entries(declared[name] ?? {})) {
      wanted.set(label, new Set([...(wanted.get(label) ?? []), ...values]));
    }
    for (const [label, values] of wanted) {
      for (const value of values) {
        if (!samples.some((labels) => labels[label] === value)) {
          problems.push(`${name}{${label}="${value}"} is not exported at start`);
        }
      }
    }
  }
  return problems;
}
