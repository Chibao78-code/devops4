// Routing cases of observability/alertmanager/alertmanager.yml (plan S4-05), kept in
// observability/alertmanager/routes.cases: `<receiver> <label=value>...` per line. The check runs
// `amtool config routes test --verify.receivers=<receiver>` for each case, so the routing tree is
// tested by Alertmanager's own code (check-alertmanager-routes.ts, CI job alertmanager-config).
// amtool checks only the receiver. A case may also expect the timings of the route it reaches, as
// `group_wait:10s group_interval:1m repeat_interval:1h` before the labels (TL decision D52: RESOLVED
// of a critical alert reaches Telegram within a minute); routeTimingProblems() checks those against
// the routing tree, with the inheritance of Alertmanager (a route without a value takes its parent's).

import { isYamlMap, parseYamlSubset, type YamlMap, type YamlValue } from './yaml-subset.ts';

export const TIMINGS = ['group_wait', 'group_interval', 'repeat_interval'] as const;
export type Timing = (typeof TIMINGS)[number];

export interface RouteCase {
  line: number;
  receiver: string;
  labels: string[];
  /** Expected timings of the route the alert reaches (only the ones the case names). */
  timings?: Partial<Record<Timing, string>>;
}

const LABEL = /^[A-Za-z_][A-Za-z0-9_]*=[^\s"'\\]*$/;
const RECEIVER = /^[A-Za-z0-9_-]+$/;
const TIMING = /^(group_wait|group_interval|repeat_interval):([0-9]+(ms|s|m|h))$/;

/** Parses routes.cases; throws with the line number on a malformed case. */
export function parseRouteCases(text: string): RouteCase[] {
  const cases: RouteCase[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return;
    const [receiver = '', ...rest] = line.split(/\s+/);
    if (!RECEIVER.test(receiver)) {
      throw new Error(`line ${index + 1}: "${receiver}" is not a receiver name`);
    }
    const timings: Partial<Record<Timing, string>> = {};
    let labels = rest;
    while (labels[0]?.includes(':') && !labels[0].includes('=')) {
      const match = TIMING.exec(labels[0]);
      if (!match) throw new Error(`line ${index + 1}: "${labels[0]}" is not a timing`);
      timings[match[1] as Timing] = match[2];
      labels = labels.slice(1);
    }
    if (labels.length === 0) throw new Error(`line ${index + 1}: no labels`);
    for (const label of labels) {
      if (!LABEL.test(label)) throw new Error(`line ${index + 1}: "${label}" is not name=value`);
    }
    if (!labels.some((label) => label.startsWith('alertname='))) {
      throw new Error(`line ${index + 1}: no alertname`);
    }
    cases.push({
      line: index + 1,
      receiver,
      labels,
      ...(Object.keys(timings).length > 0 ? { timings } : {}),
    });
  });
  return cases;
}

/** The amtool arguments of one case. */
export function amtoolArgs(configFile: string, routeCase: RouteCase): string[] {
  return [
    'config',
    'routes',
    'test',
    `--config.file=${configFile}`,
    `--verify.receivers=${routeCase.receiver}`,
    ...routeCase.labels,
  ];
}

export interface RouteResult {
  receiver: string;
  timings: Record<Timing, string>;
}

/** Alertmanager's defaults for a root route without a value. */
const DEFAULT_TIMINGS: Record<Timing, string> = {
  group_wait: '30s',
  group_interval: '5m',
  repeat_interval: '4h',
};

const MATCHER = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(=~|!~|!=|=)\s*"?(.*?)"?\s*$/;

function matches(matcher: string, labels: Record<string, string>): boolean {
  const parsed = MATCHER.exec(matcher);
  if (!parsed) throw new Error(`unsupported matcher ${matcher}`);
  const [, name = '', op, value = ''] = parsed;
  const actual = labels[name] ?? '';
  switch (op) {
    case '=':
      return actual === value;
    case '!=':
      return actual !== value;
    case '=~':
      return new RegExp(`^(?:${value})$`).test(actual);
    default:
      return !new RegExp(`^(?:${value})$`).test(actual);
  }
}

function settings(route: YamlMap, parent: RouteResult): RouteResult {
  const timings = { ...parent.timings };
  for (const timing of TIMINGS) {
    const value = route[timing];
    if (typeof value === 'string') timings[timing] = value;
  }
  const receiver = typeof route['receiver'] === 'string' ? route['receiver'] : parent.receiver;
  return { receiver, timings };
}

/**
 * The receiver and timings of the route an alert with `labels` reaches: the first child whose
 * matchers all match, recursively (no route of this repository uses `continue`).
 */
export function resolveRoute(configText: string, labels: Record<string, string>): RouteResult {
  const config = parseYamlSubset(configText);
  const root = isYamlMap(config) ? config['route'] : undefined;
  if (!isYamlMap(root)) throw new Error('alertmanager.yml has no route');
  let route: YamlMap = root;
  let result = settings(root, { receiver: '', timings: { ...DEFAULT_TIMINGS } });
  for (;;) {
    const children: YamlValue[] = Array.isArray(route['routes']) ? route['routes'] : [];
    const next = children.find(
      (child): child is YamlMap =>
        isYamlMap(child) &&
        (Array.isArray(child['matchers']) ? child['matchers'] : []).every(
          (m) => typeof m === 'string' && matches(m, labels),
        ),
    );
    if (!next) return result;
    result = settings(next, result);
    route = next;
  }
}

/** Cases whose expected timings differ from the routing tree. */
export function routeTimingProblems(configText: string, cases: RouteCase[]): string[] {
  const problems: string[] = [];
  for (const routeCase of cases) {
    if (!routeCase.timings) continue;
    const labels = Object.fromEntries(
      routeCase.labels.map((label) => [
        label.slice(0, label.indexOf('=')),
        label.slice(label.indexOf('=') + 1),
      ]),
    );
    const got = resolveRoute(configText, labels);
    for (const [timing, expected] of Object.entries(routeCase.timings)) {
      const actual = got.timings[timing as Timing];
      if (actual !== expected) {
        problems.push(`line ${routeCase.line}: ${timing} is ${actual}, expected ${expected}`);
      }
    }
  }
  return problems;
}
