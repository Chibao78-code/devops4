// Static check that deploy/compose/compose.yaml gives every service of ours the environment its
// process reads (plan S1-11: `docker compose --profile app up --build` starts every service). Not every
// developer machine has Docker, so this runs in `npm test` and as `npm run check:compose-env`.
// For each of our services, against what its process reads (the zod schema of an app, or the
// placeholders of the Caddyfile):
//   1. every variable it requires gets a value: a literal, the ENV of its image, or an interpolation
//      that has a default, is required by Compose (:?) or comes from a variable of .env.example;
//   2. every variable Compose sets is one the process reads;
//   3. every variable of .env.example that the process reads reaches its container, so a value put
//      in .env is never silently ignored by the Compose stack;
// and for the whole file:
//   4. every variable Compose interpolates is listed in .env.example, except the ones that come from
//      the shell (VERSION and GIT_SHA, the build stamps).
// Services of third-party images that compose.yaml configures only through the image's own
// variables (PostgreSQL, Redis, Mailpit) are skipped: their images document them. Official images that
// read our configuration files or that we configure with variables (Grafana, the exporters, Loki,
// Alloy) get a rule like our services: documentedEnv lists what the pinned version documents.
import { parseDockerfile } from './dockerfile-policy.ts';
import { isYamlMap, type YamlMap, type YamlValue } from './yaml-subset.ts';

export interface EnvReader {
  /** Who reads the variables, for messages, e.g. "apps/api/src/config.ts (apiEnv)". */
  name: string;
  /** Every variable it reads. */
  reads: readonly string[];
  /** The variables without a default: the process stops when one is missing or empty. */
  required: readonly string[];
}

export interface ServiceEnvRule {
  service: string;
  reader: EnvReader;
  /** ENV of the service's image, when compose.yaml builds it from a Dockerfile of this repository. */
  imageEnv?: Readonly<Record<string, string>>;
}

export interface ComposeEnvInput {
  /** compose.yaml, parsed with parseYamlSubset. */
  compose: YamlValue;
  /** The variables listed in .env.example (envFileKeys). */
  documented: ReadonlySet<string>;
  rules: readonly ServiceEnvRule[];
  /** Services of third-party images: not checked. */
  thirdParty: readonly string[];
  /** Variables Compose interpolates from the shell, not from the env file. */
  shellOnly: readonly string[];
}

/** The part of a zod object schema the check needs. */
export interface ObjectSchemaLike {
  shape: Record<string, { safeParse(value: unknown): { success: boolean } }>;
}

/** The variables of an app's zod schema: its keys, plus the ones the app reads some other way. */
export function schemaEnv(
  name: string,
  schema: ObjectSchemaLike,
  alsoReads: readonly string[] = [],
): EnvReader {
  const keys = Object.keys(schema.shape);
  return {
    name,
    reads: [...keys, ...alsoReads],
    // loadConfig (packages/telemetry) drops empty values first, so a key is required exactly when
    // its schema refuses undefined: no default and not optional.
    required: keys.filter((key) => schema.shape[key]?.safeParse(undefined).success !== true),
  };
}

/**
 * The variables of a Caddyfile: `{$NAME}` and `{$NAME:default}` (replaced when Caddy loads the file)
 * and `{env.NAME}` (read at request time, empty when unset). `{$NAME}` without a default is required.
 */
export function caddyfileEnv(name: string, text: string): EnvReader {
  const code = text
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
  const reads = new Set<string>();
  const required = new Set<string>();
  for (const match of code.matchAll(/\{\$([A-Za-z_][A-Za-z0-9_]*)(:[^}]*)?\}/g)) {
    const variable = match[1] as string;
    reads.add(variable);
    if (match[2] === undefined) required.add(variable);
  }
  for (const match of code.matchAll(/\{env\.([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
    reads.add(match[1] as string);
  }
  return { name, reads: [...reads], required: [...required] };
}

/**
 * The variables of an official image, as its documentation for the pinned version lists them. Only
 * what compose.yaml may set belongs here, each with its source; `required` are the ones the service
 * cannot do its job without in this setup (a default that never works in a container counts as none).
 */
export function documentedEnv(
  name: string,
  reads: readonly string[],
  required: readonly string[] = [],
): EnvReader {
  return { name, reads: [...new Set([...reads, ...required])], required: [...required] };
}

/**
 * The variables of Grafana provisioning files: `$NAME` and `${NAME}`, which Grafana replaces when it
 * reads the file; `$$` is a literal `$`. An unset variable becomes an empty string, so every one is
 * required. Comment lines are skipped.
 */
export function provisioningEnv(name: string, texts: readonly string[]): EnvReader {
  const reads = new Set<string>();
  for (const text of texts) {
    for (const line of text.split(/\r?\n/)) {
      if (/^\s*#/.test(line)) continue;
      for (const part of interpolations(line).found) reads.add(part.name);
    }
  }
  return { name, reads: [...reads], required: [...reads] };
}

/** One reader for a process whose variables come from several places. */
export function combinedEnv(name: string, readers: readonly EnvReader[]): EnvReader {
  return {
    name,
    reads: [...new Set(readers.flatMap((reader) => reader.reads))],
    required: [...new Set(readers.flatMap((reader) => reader.required))],
  };
}

/**
 * The variables of a configuration file whose program replaces `${NAME}` and `${NAME:-default}` when
 * it loads the file (Loki with -config.expand-env=true). One without a default is required. Comment
 * lines are skipped.
 */
export function configFileEnv(name: string, text: string): EnvReader {
  const reads = new Set<string>();
  const required = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    for (const part of interpolations(line).found) {
      reads.add(part.name);
      if (part.operator === '' || part.operator === ':?' || part.operator === '?') {
        required.add(part.name);
      }
    }
  }
  return { name, reads: [...reads], required: [...required] };
}

/**
 * The variables Alloy configuration files read with `sys.env("NAME")`. One read as the first argument
 * of `coalesce(...)` has a default; any other read is required (an unset variable is an empty string,
 * which Alloy would use as is). Comment lines (`//`) are skipped.
 */
export function alloyEnv(name: string, texts: readonly string[]): EnvReader {
  const reads = new Set<string>();
  const required = new Set<string>();
  for (const text of texts) {
    for (const line of text.split(/\r?\n/)) {
      if (/^\s*\/\//.test(line)) continue;
      for (const match of line.matchAll(/(coalesce\(\s*)?sys\.env\(\s*"([^"]+)"\s*\)/g)) {
        const variable = match[2] ?? '';
        reads.add(variable);
        if (match[1] === undefined) required.add(variable);
      }
    }
  }
  return { name, reads: [...reads], required: [...required] };
}

/** ENV of the final stage of a Dockerfile: `ENV A=1 B="x y"` and the old form `ENV A 1`. */
export function dockerfileEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  const final = parseDockerfile(text).at(-1);
  for (const instruction of final?.instructions ?? []) {
    if (instruction.keyword !== 'ENV') continue;
    const legacy = /^([A-Za-z_][A-Za-z0-9_]*)\s+([^=]*)$/.exec(instruction.args);
    if (legacy?.[1] !== undefined) {
      env[legacy[1]] = (legacy[2] ?? '').trim();
      continue;
    }
    for (const pair of instruction.args.matchAll(
      /([A-Za-z_][A-Za-z0-9_]*)=("(?:[^"\\]|\\.)*"|'[^']*'|\S*)/g,
    )) {
      env[pair[1] as string] = (pair[2] ?? '').replace(/^(["'])(.*)\1$/, '$2');
    }
  }
  return env;
}

/** The keys of a dotenv file (`KEY=value` lines); comments and blank lines are skipped. */
export function envFileKeys(text: string): Set<string> {
  const keys = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (match?.[1]) keys.add(match[1]);
  }
  return keys;
}

export interface Interpolation {
  name: string;
  /** '' for `${NAME}` and `$NAME`. */
  operator: '' | ':-' | '-' | ':?' | '?' | ':+' | '+';
  argument: string;
}

/**
 * The interpolations of a Compose value: `$NAME`, `${NAME}`, `${NAME:-default}`, `${NAME-default}`,
 * `${NAME:?error}`, `${NAME?error}`, `${NAME:+other}`, `${NAME+other}`. `$$` is a literal `$`.
 * `literal` is the text outside them.
 */
export function interpolations(value: string): { found: Interpolation[]; literal: string } {
  const found: Interpolation[] = [];
  let literal = '';
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i] as string;
    if (char !== '$') {
      literal += char;
      continue;
    }
    const next = value[i + 1];
    if (next === '$') {
      literal += '$';
      i += 1;
      continue;
    }
    if (next === '{') {
      // Find the matching brace: a default may hold another ${...}.
      let depth = 0;
      let end = -1;
      for (let j = i + 1; j < value.length; j += 1) {
        if (value[j] === '{') depth += 1;
        if (value[j] === '}') depth -= 1;
        if (depth === 0) {
          end = j;
          break;
        }
      }
      const body = end === -1 ? '' : value.slice(i + 2, end);
      const match = /^([A-Za-z_][A-Za-z0-9_]*)(?:(:-|-|:\?|\?|:\+|\+)([\s\S]*))?$/.exec(body);
      if (end === -1 || !match?.[1]) {
        throw new Error(`invalid interpolation in "${value}"`);
      }
      found.push({
        name: match[1],
        operator: (match[2] ?? '') as Interpolation['operator'],
        argument: match[3] ?? '',
      });
      i = end;
      continue;
    }
    const bare = /^[A-Za-z_][A-Za-z0-9_]*/.exec(value.slice(i + 1));
    if (bare) {
      found.push({ name: bare[0], operator: '', argument: '' });
      i += bare[0].length;
      continue;
    }
    literal += char;
  }
  return { found, literal };
}

/** Every string scalar of a parsed YAML value (aliases make some appear more than once). */
function strings(value: YamlValue): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (isYamlMap(value)) return Object.values(value).flatMap(strings);
  return [];
}

/**
 * A service's environment, from the map form or the list form (`KEY=value`). A key without a value
 * takes the variable of the same name from where Compose runs: it is returned as `${KEY}`.
 */
function serviceEnvironment(service: YamlMap): Map<string, string> {
  const env = new Map<string, string>();
  const raw = service['environment'];
  if (isYamlMap(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (Array.isArray(value) || isYamlMap(value)) {
        throw new Error(`environment ${key} is not a scalar`);
      }
      env.set(key, value ?? `\${${key}}`);
    }
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item !== 'string') throw new Error('environment list item is not a string');
      const equals = item.indexOf('=');
      if (equals === -1) env.set(item, `\${${item}}`);
      else env.set(item.slice(0, equals), item.slice(equals + 1));
    }
  }
  return env;
}

/** Why a required variable set to `value` in compose.yaml may still be empty, or undefined. */
function emptyValueReason(value: string, documented: ReadonlySet<string>): string | undefined {
  const { found, literal } = interpolations(value);
  if (literal !== '') return undefined;
  if (found.length === 0) return 'is set to an empty value';
  const certain = found.some(
    (part) =>
      ((part.operator === ':-' || part.operator === '-') && part.argument !== '') ||
      part.operator === ':?' ||
      part.operator === '?',
  );
  if (certain || found.some((part) => documented.has(part.name))) return undefined;
  const names = found.map((part) => part.name).join(', ');
  return `comes only from ${names}, which .env.example does not list, and has no default`;
}

/** Every mismatch between compose.yaml, .env.example and what the services read. */
export function composeEnvProblems(input: ComposeEnvInput): string[] {
  const { compose, documented, rules, thirdParty, shellOnly } = input;
  const problems: string[] = [];
  const services = isYamlMap(compose) ? compose['services'] : undefined;
  if (!isYamlMap(services)) return ['compose.yaml has no services'];

  const ruled = new Map(rules.map((rule) => [rule.service, rule]));
  for (const name of Object.keys(services)) {
    if (!ruled.has(name) && !thirdParty.includes(name)) {
      problems.push(`${name}: a service without a rule in the check: say what reads its variables`);
    }
  }

  for (const rule of rules) {
    const service = services[rule.service];
    if (!isYamlMap(service)) {
      problems.push(`${rule.service}: not a service of compose.yaml`);
      continue;
    }
    if (service['env_file'] !== undefined) {
      problems.push(`${rule.service}: env_file is not checked; set the variables in environment`);
    }
    const env = serviceEnvironment(service);
    const imageEnv = rule.imageEnv ?? {};
    const { reader } = rule;
    for (const key of env.keys()) {
      if (!reader.reads.includes(key)) {
        problems.push(
          `${rule.service}: compose.yaml sets ${key}, which ${reader.name} does not read`,
        );
      }
    }
    for (const key of reader.required) {
      const value = env.get(key);
      if (value === undefined) {
        if ((imageEnv[key] ?? '') === '') {
          problems.push(
            `${rule.service}: ${reader.name} requires ${key}, but compose.yaml does not set it`,
          );
        }
        continue;
      }
      const reason = emptyValueReason(value, documented);
      if (reason !== undefined) {
        problems.push(`${rule.service}: ${reader.name} requires ${key}, which ${reason}`);
      }
    }
    // Optional variables only: a missing required one is reported above.
    for (const key of reader.reads) {
      if (
        documented.has(key) &&
        !reader.required.includes(key) &&
        !env.has(key) &&
        imageEnv[key] === undefined
      ) {
        problems.push(
          `${rule.service}: .env.example lists ${key}, which ${reader.name} reads, but compose.yaml ` +
            `does not pass it, so a value in .env has no effect on ${rule.service}`,
        );
      }
    }
  }

  const interpolated = new Set(
    strings(compose).flatMap((value) => interpolations(value).found.map((part) => part.name)),
  );
  for (const name of [...interpolated].sort()) {
    if (!documented.has(name) && !shellOnly.includes(name)) {
      problems.push(`compose.yaml interpolates ${name}, which .env.example does not list`);
    }
  }
  return problems;
}
