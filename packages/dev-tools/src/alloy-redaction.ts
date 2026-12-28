// Usage: node packages/dev-tools/src/alloy-redaction.ts [--alloy <alloy binary>]
// The two redaction layers of plan S3-04 (architecture.md section 7.3), end to end with a fake
// buyer: the real logger of packages/telemetry (pino redact, layer 1) writes log lines that carry
// the buyer's e-mail address and phone number in redacted fields and in free text, access log
// lines like Caddy's carry them URL-encoded in the query string (REM-04), then the real Alloy
// binary runs them through modules/flashmart.alloy (layer 2, observability/alloy/test/
// redaction.alloy) and loki.echo prints what Loki would receive. Exit 0 when every line arrived,
// none of them holds the e-mail or the phone in any form, and the labels are env, service and
// container; 1 otherwise; 2 when Alloy cannot run. The binary: --alloy, else $ALLOY_BIN, else
// `alloy` on PATH.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '../../telemetry/src/logger.ts';
import { STREAM_LABELS } from './loki-streams.ts';

export const MODULE_FILE = 'observability/alloy/modules/flashmart.alloy';
export const TEST_CONFIG = 'observability/alloy/test/redaction.alloy';
/** The HTTP port of the test Alloy (a dev-obs port, team brief). Alloy refuses port 0. */
export const ALLOY_TEST_PORT = 19146;

/** The fake buyer. Neither value may reach Loki. */
export const FAKE_EMAIL = 'fake.buyer+s304@example.com';
export const FAKE_PHONE = '0912 345 678';
/** The same phone in the international form. */
export const FAKE_PHONE_INTERNATIONAL = '+84 912 345 678';

/**
 * Forms of a secret to look for: as written, without separators (a phone typed as 0912345678),
 * JSON-escaped, and URL-encoded as a browser puts it in a query string (%40, %2B, %20).
 */
export function secretForms(secret: string): string[] {
  const compact = secret.replace(/[ .-]/g, '');
  return [
    ...new Set([
      secret,
      compact,
      JSON.stringify(secret).slice(1, -1),
      encodeURIComponent(secret),
      encodeURIComponent(compact),
    ]),
  ];
}

/**
 * Log lines of a request that fails for the fake buyer, written by the logger of the services.
 * pino replaces the fields it knows; the e-mail inside a message and an error stays in clear text
 * after layer 1, which is why layer 2 exists.
 */
export function layerOneLines(): string[] {
  const written: string[] = [];
  const logger = createLogger({
    service: 'api',
    env: 'test',
    version: '0.0.0-test',
    destination: { write: (line: string) => written.push(line) },
  });
  logger.info(
    {
      event: 'order.created',
      request_id: '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77',
      order_id: 'b7e0c3d2-1a4f-4e8b-9c21-5d6e7f8a9b0c',
      customer: { email: FAKE_EMAIL, phone: FAKE_PHONE },
      http: { method: 'POST', route: '/api/orders', status_code: 201, duration_ms: 143 },
      total_vnd: 1990000,
    },
    'order created',
  );
  logger.error(
    {
      event: 'email.failed',
      request_id: '6f1c2a9e-3b7d-4c1e-9a55-2d8e4b1f0c77',
      err: new Error(`550 mailbox ${FAKE_EMAIL} unavailable`),
    },
    `sending to ${FAKE_EMAIL} failed, buyer phone ${FAKE_PHONE}`,
  );
  logger.warn({ email: FAKE_EMAIL, phone: FAKE_PHONE.replace(/ /g, '') }, 'top-level fields');
  return written.map((line) => line.replace(/\n$/, ''));
}

/**
 * Access log lines of Caddy (it does not use pino, so only layer 2 protects them) for requests
 * whose query string carries the fake buyer's e-mail and phone, URL-encoded by the browser:
 * %40 for @, %2B for +, %20 for a space (REM-04).
 */
export function caddyLines(): string[] {
  const line = (uri: string) =>
    JSON.stringify({
      level: 'info',
      ts: 1797907142.4890842,
      logger: 'http.log.access.log0',
      msg: 'handled request',
      request: { remote_ip: '10.89.0.1', method: 'GET', host: 'localhost:8080', uri },
      duration: 0.004215,
      size: 512,
      status: 200,
    });
  const q = encodeURIComponent;
  return [
    line(`/api/public/products?email=${q(FAKE_EMAIL)}&phone=${q(FAKE_PHONE_INTERNATIONAL)}`),
    line(
      `/search?q=${q(`call ${FAKE_PHONE}`)}&tel=${q(FAKE_PHONE_INTERNATIONAL.replace(/ /g, ''))}`,
    ),
  ];
}

/** The stage.replace expressions of the module, in order, with their replacement. */
export function replaceStages(moduleText: string): { expression: string; replace: string }[] {
  return [
    ...moduleText.matchAll(
      /stage\.replace\s*\{\s*expression\s*=\s*`([^`]*)`\s*replace\s*=\s*"([^"]*)"/g,
    ),
  ].map((match) => ({ expression: match[1] ?? '', replace: match[2] ?? '' }));
}

/**
 * What stage.replace of Alloy 1.23.0 does (internal/component/loki/process/stages/replace.go):
 * every capture group that took part in a match is replaced, the rest of the match is kept, and a
 * group that did not take part is skipped. The patterns of the module use only syntax that RE2
 * (Alloy) and JavaScript read the same way.
 */
export function applyReplaceStages(
  line: string,
  stages: readonly { expression: string; replace: string }[],
): string {
  let result = line;
  for (const { expression, replace } of stages) {
    let output = '';
    let last = 0;
    for (const match of result.matchAll(new RegExp(expression, 'gd'))) {
      for (const span of match.indices?.slice(1) ?? []) {
        if (span === undefined || span[0] < last) continue;
        output += result.slice(last, span[0]) + replace;
        last = span[1];
      }
    }
    result = output + result.slice(last);
  }
  return result;
}

export interface EchoEntry {
  labels: Record<string, string>;
  entry: string;
  structuredMetadata: Record<string, string>;
}

/** The logfmt pairs of one Alloy log line; quoted values are unescaped. */
export function parseLogfmt(line: string): Record<string, string> {
  const pairs: Record<string, string> = {};
  for (const match of line.matchAll(/([A-Za-z_][\w.]*)=("(?:[^"\\]|\\.)*"|\S*)/g)) {
    const raw = match[2] ?? '';
    pairs[match[1] ?? ''] = raw.startsWith('"') ? (JSON.parse(raw) as string) : raw;
  }
  return pairs;
}

/** `{a="1", b="2"}` (a Loki label set as Alloy prints it) as an object. */
export function parseLabelSet(text: string): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const match of text.matchAll(/([A-Za-z_]\w*)="((?:[^"\\]|\\.)*)"/g)) {
    labels[match[1] ?? ''] = JSON.parse(`"${match[2] ?? ''}"`) as string;
  }
  return labels;
}

/** The entries loki.echo printed in the output of Alloy. */
export function parseEchoEntries(output: string): EchoEntry[] {
  return output
    .split(/\r?\n/)
    .filter((line) => line.includes('msg="received log entry"'))
    .map((line) => {
      const pairs = parseLogfmt(line);
      const metadata = pairs['structured_metadata'];
      return {
        labels: parseLabelSet(pairs['labels'] ?? ''),
        entry: pairs['entry'] ?? '',
        structuredMetadata:
          metadata === undefined || metadata === ''
            ? {}
            : (JSON.parse(metadata) as Record<string, string>),
      };
    });
}

/** Fields of a JSON line named email or phone, at any depth, with their value (path, value). */
export function personalFields(line: string): [string, unknown][] {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return [];
  }
  const found: [string, unknown][] = [];
  const walk = (node: unknown, path: string) => {
    if (node === null || typeof node !== 'object') return;
    for (const [key, child] of Object.entries(node)) {
      const childPath = path === '' ? key : `${path}.${key}`;
      if (key === 'email' || key === 'phone') found.push([childPath, child]);
      else walk(child, childPath);
    }
  };
  walk(value, '');
  return found;
}

/** Everything wrong with what Alloy printed for `sent` lines. */
export function redactionProblems(output: string, sent: number): string[] {
  const problems: string[] = [];
  const entries = parseEchoEntries(output);
  if (entries.length !== sent) problems.push(`${sent} line(s) sent, ${entries.length} received`);
  for (const secret of [FAKE_EMAIL, FAKE_PHONE, FAKE_PHONE_INTERNATIONAL]) {
    for (const form of secretForms(secret)) {
      if (output.includes(form)) problems.push(`"${form}" reached the output of Alloy`);
    }
  }
  for (const [index, { labels, entry, structuredMetadata }] of entries.entries()) {
    const extra = Object.keys(labels).filter(
      (name) => !(STREAM_LABELS as readonly string[]).includes(name),
    );
    if (extra.length > 0) problems.push(`entry ${index + 1}: labels ${extra.join(', ')}`);
    // Layer 1 must have done its part: a field pino knows is [REDACTED], not [EMAIL] from Alloy.
    for (const [path, value] of personalFields(entry)) {
      if (value !== '[REDACTED]') {
        problems.push(
          `entry ${index + 1}: ${path} is ${JSON.stringify(value)}, not [REDACTED] (pino redact)`,
        );
      }
    }
    if (entry.includes('request_id') && structuredMetadata['request_id'] === undefined) {
      problems.push(`entry ${index + 1}: request_id is not structured metadata`);
    }
  }
  return problems;
}

/** Runs Alloy on the test config until it printed `expected` entries or `timeoutMs` passed. */
export async function runAlloy(
  alloy: string,
  inputFile: string,
  dataDir: string,
  expected: number,
  timeoutMs = 30_000,
): Promise<string> {
  const config = fileURLToPath(new URL(`../../../${TEST_CONFIG}`, import.meta.url));
  const child = spawn(
    alloy,
    [
      'run',
      config,
      `--server.http.listen-addr=127.0.0.1:${ALLOY_TEST_PORT}`,
      `--storage.path=${dataDir}`,
    ],
    { env: { ...process.env, INPUT_FILE: inputFile }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let output = '';
  return await new Promise<string>((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      child.kill();
    };
    const timer = setTimeout(() => {
      finish();
      resolve(output);
    }, timeoutMs);
    const read = (chunk: Buffer) => {
      output += chunk.toString('utf8');
      if (parseEchoEntries(output).length >= expected) {
        finish();
        resolve(output);
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve(output + (code !== null && code !== 0 ? `\nalloy exited with ${code}` : ''));
    });
  });
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length !== 0 && (args.length !== 2 || args[0] !== '--alloy')) {
    console.error('usage: alloy-redaction.ts [--alloy <alloy binary>]');
    process.exit(2);
  }
  const alloy = args[1] ?? process.env['ALLOY_BIN'] ?? 'alloy';
  const lines = [...layerOneLines(), ...caddyLines()];
  const dir = mkdtempSync(join(tmpdir(), 'flashmart-redaction-'));
  let output = '';
  let failure: string | undefined;
  try {
    const input = join(dir, 'api.log');
    writeFileSync(input, `${lines.join('\n')}\n`);
    output = await runAlloy(alloy, input, join(dir, 'data'), lines.length);
  } catch (error) {
    failure = `${alloy}: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (failure !== undefined) {
    console.error(`error: ${failure}`);
    process.exit(2);
  }
  const problems = redactionProblems(output, lines.length);
  if (parseEchoEntries(output).length === 0)
    console.error(output.split('\n').slice(-10).join('\n'));
  for (const entry of parseEchoEntries(output)) console.log(entry.entry);
  for (const problem of problems) console.error(`problem: ${problem}`);
  console.log(
    problems.length === 0
      ? `${lines.length} line(s) through pino, Caddy and Alloy: no e-mail or phone of the fake buyer left`
      : `${problems.length} problem(s)`,
  );
  process.exit(problems.length === 0 ? 0 : 1);
}

/** For the unit test: the module as it is in the repository. */
export function readModule(): string {
  return readFileSync(new URL(`../../../${MODULE_FILE}`, import.meta.url), 'utf8');
}
