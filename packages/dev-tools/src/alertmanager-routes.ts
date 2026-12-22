// Routing cases of observability/alertmanager/alertmanager.yml (plan S4-05), kept in
// observability/alertmanager/routes.cases: `<receiver> <label=value>...` per line. The check runs
// `amtool config routes test --verify.receivers=<receiver>` for each case, so the routing tree is
// tested by Alertmanager's own code (check-alertmanager-routes.ts, CI job alertmanager-config).

export interface RouteCase {
  line: number;
  receiver: string;
  labels: string[];
}

const LABEL = /^[A-Za-z_][A-Za-z0-9_]*=[^\s"'\\]*$/;
const RECEIVER = /^[A-Za-z0-9_-]+$/;

/** Parses routes.cases; throws with the line number on a malformed case. */
export function parseRouteCases(text: string): RouteCase[] {
  const cases: RouteCase[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return;
    const [receiver = '', ...labels] = line.split(/\s+/);
    if (!RECEIVER.test(receiver)) {
      throw new Error(`line ${index + 1}: "${receiver}" is not a receiver name`);
    }
    if (labels.length === 0) throw new Error(`line ${index + 1}: no labels`);
    for (const label of labels) {
      if (!LABEL.test(label)) throw new Error(`line ${index + 1}: "${label}" is not name=value`);
    }
    if (!labels.some((label) => label.startsWith('alertname='))) {
      throw new Error(`line ${index + 1}: no alertname`);
    }
    cases.push({ line: index + 1, receiver, labels });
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
