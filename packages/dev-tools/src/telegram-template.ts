// Usage: npm run check:telegram-template -- [--amtool <path>]   (or $env:AMTOOL_BIN, default amtool)
// The Telegram message of observability/alertmanager/templates/telegram.tmpl must fit Telegram's
// limits (TL decision D84). Alertmanager 0.35.1 (notify/telegram/telegram.go, parse_mode HTML)
// replaces a message over 32 KiB, or over 4096 characters once tags are removed and entities
// decoded, with "message length exceeds Telegram limits": the on-call person would see neither the
// alert nor its runbook. The check renders the template with `amtool template render
// --template.type=html` (the html/template engine Alertmanager uses for parse_mode HTML) for
// groups of every shape, the largest being 30 alerts with 600 character descriptions and 150
// character URLs, and asserts: the header first, every <b> and <a> closed, nothing unescaped, at
// most 32 KiB and 4096 visible characters, at most 5 alerts (firing before resolved), descriptions
// cut to 400 characters with "…", and a last line that counts the alerts left out.
// Exit 0 when every case passes, 1 otherwise, 2 when amtool cannot run.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Telegram rejects formatted input over 1 << 15 bytes (Alertmanager maxMessageLenBytes). */
export const MAX_BYTES = 1 << 15;
/** Telegram's limit after entity parsing (Alertmanager maxMessageLenRunes). */
export const MAX_CHARS = 4096;
/** D84: alerts shown per message, and the length a description is cut to. */
export const MAX_ALERTS = 5;
export const MAX_DESCRIPTION = 400;
export const TEMPLATE_GLOB = 'observability/alertmanager/templates/*.tmpl';
/** The message of the telegram receiver of alertmanager.yml. */
export const MESSAGE = '{{ template "flashmart.telegram.message" . }}';

export interface TemplateAlert {
  status: 'firing' | 'resolved';
  labels: Record<string, string>;
  annotations: Record<string, string>;
  startsAt: string;
  endsAt: string;
  generatorURL: string;
  fingerprint: string;
}

/** https://pkg.go.dev/github.com/prometheus/alertmanager/template#Data, as amtool reads it. */
export interface TemplateData {
  receiver: string;
  status: 'firing' | 'resolved';
  alerts: TemplateAlert[];
  groupLabels: Record<string, string>;
  commonLabels: Record<string, string>;
  commonAnnotations: Record<string, string>;
  externalURL: string;
}

/**
 * Text of exactly `length` characters with the characters html must escape (& < > " ' +), and
 * `&<>` at positions 397 to 399, right before the cut of a description: escaping before cutting
 * would split an entity there.
 */
export function filler(length: number, seed: string): string {
  const unit = `${seed} restarted <again> & "twice" since O'Brien's deploy +1; `;
  let text = '';
  while (text.length < length) text += unit;
  text = text.slice(0, length);
  if (length > MAX_DESCRIPTION) {
    text = `${text.slice(0, MAX_DESCRIPTION - 3)}&<>${text.slice(MAX_DESCRIPTION)}`;
  }
  return text;
}

/** A URL of exactly `length` characters, with & in its query. */
export function longUrl(length: number, path: string): string {
  const start = `https://grafana.flashmart.example/${path}?orgId=1&var-env=staging&var-pad=`;
  return (start + 'x'.repeat(Math.max(0, length - start.length))).slice(0, length);
}

export interface GroupShape {
  name: string;
  firing: number;
  resolved: number;
  descriptionLength: number;
  urlLength: number;
}

/**
 * Template data of one group of ContainerRestarted alerts (alertname and env in common). The
 * resolved alerts come first in the list, so a template that shows them in list order fails.
 */
export function groupData(shape: GroupShape): TemplateData {
  const alerts: TemplateAlert[] = [];
  const total = shape.firing + shape.resolved;
  for (let i = 0; i < total; i += 1) {
    const firing = i >= shape.resolved;
    const container = `flashmart-svc-${String(i + 1).padStart(2, '0')}`;
    alerts.push({
      status: firing ? 'firing' : 'resolved',
      labels: {
        alertname: 'ContainerRestarted',
        env: 'staging',
        severity: 'warning',
        container,
      },
      annotations: {
        summary: `Container ${container} restarted <3 times> & more`,
        description: filler(shape.descriptionLength, container),
        runbook_url: longUrl(shape.urlLength, 'runbooks/ContainerRestarted'),
        dashboard_url: longUrl(shape.urlLength, 'd/flashmart-infrastructure'),
      },
      startsAt: '2026-12-29T10:00:00Z',
      endsAt: firing ? '0001-01-01T00:00:00Z' : '2026-12-29T10:20:00Z',
      generatorURL: longUrl(shape.urlLength, 'graph'),
      fingerprint: (i + 1).toString(16).padStart(16, '0'),
    });
  }
  const groupLabels = { alertname: 'ContainerRestarted', env: 'staging' };
  return {
    receiver: 'telegram',
    status: shape.firing > 0 ? 'firing' : 'resolved',
    alerts,
    groupLabels,
    commonLabels: { ...groupLabels, severity: 'warning' },
    commonAnnotations: {},
    externalURL: 'http://alertmanager.flashmart.example:9093',
  };
}

/** The groups the check renders. The first is the one of the brief (D84). */
export const SHAPES: readonly GroupShape[] = [
  { name: '30 firing', firing: 30, resolved: 0, descriptionLength: 600, urlLength: 150 },
  { name: '4 firing, 6 resolved', firing: 4, resolved: 6, descriptionLength: 600, urlLength: 150 },
  { name: '12 resolved', firing: 0, resolved: 12, descriptionLength: 600, urlLength: 150 },
  { name: '5 firing', firing: 5, resolved: 0, descriptionLength: 400, urlLength: 150 },
  { name: '2 firing, short', firing: 2, resolved: 0, descriptionLength: 120, urlLength: 60 },
];

// Telegram decodes &lt; &gt; &amp; &quot; and numeric entities, with or without the semicolon.
const ENTITY = /&(?:(lt|gt|amp|quot);?|#([0-9]{1,7});?|#x([0-9a-fA-F]{1,6});?)/y;
const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"' };
const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^<>]*)>/y;
/** The tags this template may use; Telegram knows more, the template needs only these. */
const ALLOWED_TAGS = new Set(['b', 'a']);

interface Token {
  kind: 'text' | 'tag';
  value: string;
  closing?: boolean;
  name?: string;
  attributes?: string;
}

/** Splits a Telegram HTML message into decoded text and tags; problems for stray < > &. */
function tokenize(html: string): { tokens: Token[]; problems: string[] } {
  const tokens: Token[] = [];
  const problems: string[] = [];
  let text = '';
  let i = 0;
  const flush = () => {
    if (text !== '') tokens.push({ kind: 'text', value: text });
    text = '';
  };
  while (i < html.length) {
    const char = html[i] ?? '';
    if (char === '<') {
      TAG.lastIndex = i;
      const tag = TAG.exec(html);
      if (tag) {
        flush();
        tokens.push({
          kind: 'tag',
          value: tag[0],
          closing: tag[1] === '/',
          name: (tag[2] ?? '').toLowerCase(),
          attributes: tag[3] ?? '',
        });
        i += tag[0].length;
        continue;
      }
      problems.push(`unescaped < at offset ${i}`);
    } else if (char === '>') {
      problems.push(`unescaped > at offset ${i}`);
    } else if (char === '&') {
      ENTITY.lastIndex = i;
      const entity = ENTITY.exec(html);
      if (entity) {
        const [raw, named, decimal, hex] = entity;
        text +=
          named !== undefined
            ? (NAMED[named] ?? '')
            : String.fromCodePoint(Number.parseInt(decimal ?? hex ?? '', decimal ? 10 : 16));
        i += raw.length;
        continue;
      }
      problems.push(`unescaped & at offset ${i}`);
    }
    text += char;
    i += 1;
  }
  flush();
  return { tokens, problems };
}

/** What Telegram shows: tags removed, entities decoded. */
export function visibleText(html: string): string {
  return tokenize(html)
    .tokens.filter((token) => token.kind === 'text')
    .map((token) => token.value)
    .join('');
}

/** Unknown tags, tags not closed or closed out of order, links without href, stray < > &. */
export function markupProblems(html: string): string[] {
  const { tokens, problems } = tokenize(html);
  const open: string[] = [];
  for (const token of tokens) {
    if (token.kind !== 'tag') continue;
    const name = token.name ?? '';
    if (!ALLOWED_TAGS.has(name)) {
      problems.push(`tag <${name}> is not one the template uses`);
      continue;
    }
    if (token.closing) {
      const top = open.pop();
      if (top !== name) problems.push(`</${name}> closes ${top ? `<${top}>` : 'nothing'}`);
    } else {
      if (name === 'a' && !/^\s+href="[^"]+"\s*$/.test(token.attributes ?? '')) {
        problems.push(`<a${token.attributes ?? ''}> has no href`);
      }
      open.push(name);
    }
  }
  for (const name of open) problems.push(`<${name}> is never closed`);
  return problems;
}

/** Bytes and visible characters (UTF-16 units, stricter than the runes Alertmanager counts). */
export function sizeProblems(html: string): string[] {
  const problems: string[] = [];
  const bytes = Buffer.byteLength(html, 'utf8');
  if (bytes > MAX_BYTES) problems.push(`${bytes} bytes, Telegram takes ${MAX_BYTES}`);
  const chars = visibleText(html).length;
  if (chars > MAX_CHARS) problems.push(`${chars} visible characters, Telegram takes ${MAX_CHARS}`);
  return problems;
}

/** A description as the message must show it: at most 400 characters, then "…". */
export function shownDescription(description: string): string {
  const chars = [...description];
  return chars.length > MAX_DESCRIPTION
    ? `${chars.slice(0, MAX_DESCRIPTION).join('')}…`
    : description;
}

/** Everything wrong with the rendered message of `data` (D84). */
export function messageProblems(data: TemplateData, html: string): string[] {
  const problems = [...markupProblems(html), ...sizeProblems(html)];
  const lines = html.split('\n');
  const status = data.status === 'firing' ? '🔥 <b>FIRING</b>' : '✅ <b>RESOLVED</b>';
  const header = `${status} <b>${data.commonLabels['alertname'] ?? ''}</b>`;
  if (lines[0] !== header) problems.push(`first line is ${JSON.stringify(lines[0])}`);
  const firing = data.alerts.filter((alert) => alert.status === 'firing');
  const resolved = data.alerts.filter((alert) => alert.status === 'resolved');
  const shown = [...firing, ...resolved].slice(0, MAX_ALERTS);
  const bullets = lines
    .map((line) => visibleText(line))
    .filter((line) => line.startsWith('• ') || line.startsWith('◦ '));
  const expected = shown.map(
    (alert) => `${alert.status === 'firing' ? '•' : '◦'} ${alert.annotations['summary'] ?? ''}`,
  );
  if (bullets.length !== expected.length) {
    problems.push(`${bullets.length} alert(s) shown, expected ${expected.length}`);
  }
  const wrong = expected.findIndex((line, index) => bullets[index] !== line);
  if (wrong >= 0) {
    problems.push(
      `alert ${wrong + 1} is ${JSON.stringify(bullets[wrong] ?? null)}, expected ${JSON.stringify(expected[wrong])}`,
    );
  }
  const text = visibleText(html);
  for (const alert of shown) {
    const description = shownDescription(alert.annotations['description'] ?? '');
    if (!text.includes(`${description}\n`)) {
      problems.push(`description of ${alert.labels['container'] ?? '?'} is not shown as expected`);
    }
  }
  const hidden = data.alerts.length - shown.length;
  const last = visibleText(lines.filter((line) => line.trim() !== '').at(-1) ?? '');
  const more = `+ ${hidden} more in this group, see Alertmanager or Grafana`;
  if (hidden > 0 && last !== more) problems.push(`last line is ${JSON.stringify(last)}`);
  if (hidden === 0 && text.includes('more in this group')) problems.push('"more" line, none left');
  return problems;
}

/** The amtool arguments that render MESSAGE with `dataFile`. */
export function amtoolArgs(templateGlob: string, dataFile: string): string[] {
  return [
    'template',
    'render',
    `--template.glob=${templateGlob}`,
    `--template.text=${MESSAGE}`,
    '--template.type=html',
    `--template.data=${dataFile}`,
  ];
}

if (import.meta.main) {
  const flag = process.argv.indexOf('--amtool');
  const amtool =
    (flag >= 0 ? process.argv[flag + 1] : undefined) ?? process.env['AMTOOL_BIN'] ?? 'amtool';
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'flashmart-telegram-'));
  let failed = 0;
  try {
    for (const shape of SHAPES) {
      const data = groupData(shape);
      const dataFile = join(dir, 'data.json');
      writeFileSync(dataFile, JSON.stringify(data));
      const run = spawnSync(amtool, amtoolArgs(TEMPLATE_GLOB, dataFile), {
        cwd: root,
        encoding: 'utf8',
      });
      if (run.error !== undefined || run.status !== 0) {
        console.error(`error: ${amtool}: ${run.error?.message ?? run.stderr.trim()}`);
        process.exitCode = 2;
        break;
      }
      const html = run.stdout;
      const problems = messageProblems(data, html);
      if (problems.length > 0) failed += 1;
      console.log(
        `${problems.length === 0 ? 'ok  ' : 'FAIL'} ${shape.name}: ` +
          `${Buffer.byteLength(html, 'utf8')} bytes, ${visibleText(html).length} visible characters`,
      );
      for (const problem of problems) console.log(`     ${problem}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (process.exitCode !== 2) {
    console.log(`${SHAPES.length} message case(s), ${failed} failed.`);
    process.exitCode = failed === 0 ? 0 : 1;
  }
}
