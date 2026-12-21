// A parser for the part of YAML that the Compose files and workflows of this repository use. The
// repository has no YAML package (new dependencies need the TL), and the checks only need the
// structure: block mappings and sequences, flow sequences (also over several lines), plain and quoted
// scalars, block scalars (`|`, `>`, with `-` or `+`), comments, anchors, aliases and the merge key
// `<<`. Anything else (flow mappings, tags, indentation indicators, several documents) throws a
// YamlSubsetError with its line, so a check built on this parser fails loudly instead of misreading a
// file. Scalars stay strings, because the checks do not need YAML's types; a key without a value is
// null.

export type YamlValue = string | null | YamlValue[] | YamlMap;
export interface YamlMap {
  [key: string]: YamlValue;
}

export class YamlSubsetError extends Error {
  readonly line: number;

  constructor(line: number, message: string) {
    super(`line ${line}: ${message}`);
    this.name = 'YamlSubsetError';
    this.line = line;
  }
}

interface Line {
  /** 1-based line number in the file. */
  number: number;
  indent: number;
  /** The content after the indent, without comment and trailing spaces. */
  text: string;
  /** The raw lines of a block scalar (`key: |`, `- >-`) that this line starts. */
  block?: string[];
}

const ANCHOR_NAME = /^[^\s,[\]{}]+$/;
/** The header of a block scalar at the end of a line: `|` or `>`, then an optional chomping sign. */
const BLOCK_HEADER = /(?:^|:\s+|^-\s+)([|>])([-+]?)$/;

export function isYamlMap(value: YamlValue | undefined): value is YamlMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parses one YAML document of the supported subset. */
export function parseYamlSubset(text: string): YamlValue {
  return new Parser(logicalLines(text)).parseDocument();
}

/** Scans `text` and calls `visit` for each character outside quoted scalars. */
function scanOutsideQuotes(
  text: string,
  line: number,
  visit: (char: string, index: number) => boolean | void,
): void {
  let quote: "'" | '"' | undefined;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] as string;
    if (quote === "'") {
      if (char === "'" && text[i + 1] === "'") i += 1;
      else if (char === "'") quote = undefined;
      continue;
    }
    if (quote === '"') {
      if (char === '\\') i += 1;
      else if (char === '"') quote = undefined;
      continue;
    }
    // A quote opens a scalar only where a scalar can start: at the start, after "key: ", "- ", "[" or
    // ",". A quote anywhere else (it's, a="b", "::x::") is part of a plain scalar.
    if (
      (char === "'" || char === '"') &&
      /^\s*$|(?:^|\s)-\s+$|:\s+$|[[,]\s*$/.test(text.slice(0, i))
    ) {
      quote = char;
      continue;
    }
    if (visit(char, i) === true) return;
  }
  if (quote !== undefined) throw new YamlSubsetError(line, 'unterminated quoted scalar');
}

function withoutComment(text: string, line: number): string {
  let end = text.length;
  scanOutsideQuotes(text, line, (char, index) => {
    if (char === '#' && (index === 0 || /\s/.test(text[index - 1] as string))) {
      end = index;
      return true;
    }
  });
  return text.slice(0, end).trimEnd();
}

function bracketDepth(text: string, line: number): number {
  let depth = 0;
  scanOutsideQuotes(text, line, (char) => {
    if (char === '[') depth += 1;
    if (char === ']') depth -= 1;
  });
  return depth;
}

/** Lines without blanks and comments; a flow sequence spread over several lines becomes one line. */
function logicalLines(text: string): Line[] {
  const lines: Line[] = [];
  const raw = text.split(/\r?\n/);
  for (let i = 0; i < raw.length; i += 1) {
    const content = raw[i] as string;
    const number = i + 1;
    const indentText = /^[ \t]*/.exec(content)?.[0] ?? '';
    if (indentText.includes('\t') && content.trim() !== '') {
      throw new YamlSubsetError(number, 'tab in indentation');
    }
    let body = withoutComment(content.slice(indentText.length), number);
    if (body === '') continue;
    if (/^(---|\.\.\.)(\s|$)/.test(body) || body.startsWith('%')) {
      throw new YamlSubsetError(number, 'directives and several documents are not supported');
    }
    // A block scalar keeps its lines as they are: they are text, not YAML (no comments, no quotes).
    if (BLOCK_HEADER.test(body)) {
      const block: string[] = [];
      for (let next = raw[i + 1]; next !== undefined; next = raw[i + 1]) {
        const nextIndent = (/^ */.exec(next)?.[0] ?? '').length;
        if (next.trim() !== '' && nextIndent <= indentText.length) break;
        block.push(next);
        i += 1;
      }
      lines.push({ number, indent: indentText.length, text: body, block });
      continue;
    }
    if (/(?:^|:\s+|^-\s+)[|>][-+0-9]*$/.test(body)) {
      throw new YamlSubsetError(number, 'block scalar indentation indicators are not supported');
    }
    let depth = bracketDepth(body, number);
    while (depth > 0) {
      i += 1;
      if (i >= raw.length) throw new YamlSubsetError(number, 'unterminated flow sequence');
      const next = withoutComment((raw[i] as string).trim(), i + 1);
      body = `${body} ${next}`;
      depth = bracketDepth(body, number);
    }
    lines.push({ number, indent: indentText.length, text: body });
  }
  return lines;
}

function isSequenceItem(text: string): boolean {
  return text === '-' || text.startsWith('- ');
}

/** `key: rest` when `text` is a mapping entry, else undefined. Quoted keys are allowed. */
function splitEntry(text: string, line: number): { key: string; rest: string } | undefined {
  if (text.startsWith("'") || text.startsWith('"')) {
    let end = -1;
    scanOutsideQuotes(text, line, (_char, index) => {
      end = index;
      return true;
    });
    const quotedEnd = end === -1 ? text.length : end;
    const after = text.slice(quotedEnd);
    const match = /^\s*:(\s|$)/.exec(after);
    if (!match) return undefined;
    return {
      key: parseScalar(text.slice(0, quotedEnd).trimEnd(), line) ?? '',
      rest: after.slice(match[0].length).trim(),
    };
  }
  const match = /^([^\s'"[\]{},#&*!|>][^:]*?|[^\s'"[\]{},#&*!|>]):(\s|$)/.exec(text);
  if (!match?.[1]) return undefined;
  return { key: match[1].trim(), rest: text.slice(match[0].length).trim() };
}

function parseScalar(text: string, line: number): string | null {
  if (text.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(text)) {
      throw new YamlSubsetError(line, `text after a quoted scalar: ${text}`);
    }
    return text.slice(1, -1).replaceAll("''", "'");
  }
  if (text.startsWith('"')) {
    if (!/^"(?:[^"\\]|\\.)*"$/.test(text)) {
      throw new YamlSubsetError(line, `text after a quoted scalar: ${text}`);
    }
    const escapes: Record<string, string> = { '\\': '\\', '"': '"', '/': '/', n: '\n', t: '\t' };
    return text.slice(1, -1).replace(/\\(.)/g, (_whole, char: string) => {
      const value = escapes[char];
      if (value === undefined) throw new YamlSubsetError(line, `unsupported escape \\${char}`);
      return value;
    });
  }
  if (text === '' || text === '~' || text === 'null') return null;
  return text;
}

/** The items of a flow sequence `[a, 'b', *c, [d]]`; a trailing comma is allowed. */
function splitFlowItems(text: string, line: number): string[] {
  const items: string[] = [];
  let depth = 0;
  let start = 1;
  let closed = -1;
  scanOutsideQuotes(text, line, (char, index) => {
    if (char === '[') depth += 1;
    if (char === ']') {
      depth -= 1;
      if (depth === 0) {
        items.push(text.slice(start, index));
        closed = index;
        return true;
      }
    }
    if (char === ',' && depth === 1) {
      items.push(text.slice(start, index));
      start = index + 1;
    }
  });
  if (closed !== text.length - 1) {
    throw new YamlSubsetError(line, `text after a flow sequence: ${text}`);
  }
  const trimmed = items.map((item) => item.trim());
  if (trimmed.at(-1) === '') trimmed.pop();
  if (trimmed.includes('')) throw new YamlSubsetError(line, `empty item in ${text}`);
  return trimmed;
}

class Parser {
  readonly #lines: Line[];
  readonly #anchors = new Map<string, YamlValue>();
  #pos = 0;

  constructor(lines: Line[]) {
    this.#lines = lines;
  }

  parseDocument(): YamlValue {
    const first = this.#lines[0];
    if (first === undefined) return null;
    const value = this.#parseNode(first.indent);
    const extra = this.#lines[this.#pos];
    if (extra !== undefined) throw new YamlSubsetError(extra.number, 'unexpected indentation');
    return value;
  }

  #peek(): Line | undefined {
    return this.#lines[this.#pos];
  }

  /** The block node that starts at the current line, whose indent is `indent`. */
  #parseNode(indent: number): YamlValue {
    const line = this.#peek();
    if (line === undefined) return null;
    if (isSequenceItem(line.text)) return this.#parseSequence(indent);
    if (splitEntry(line.text, line.number) === undefined) {
      // A flow sequence or a scalar on its own line, e.g. the value of `test:` on the next lines.
      this.#pos += 1;
      return this.#parseInline(line.text, line.number);
    }
    return this.#parseMapping(indent);
  }

  #parseMapping(indent: number): YamlMap {
    const entries: YamlMap = {};
    const merges: { value: YamlValue; line: number }[] = [];
    for (
      let line = this.#peek();
      line !== undefined && line.indent >= indent;
      line = this.#peek()
    ) {
      if (line.indent > indent) throw new YamlSubsetError(line.number, 'unexpected indentation');
      if (isSequenceItem(line.text)) {
        throw new YamlSubsetError(line.number, 'a sequence item where a mapping key is expected');
      }
      const entry = splitEntry(line.text, line.number);
      if (entry === undefined) {
        throw new YamlSubsetError(line.number, `expected "key: value", got: ${line.text}`);
      }
      this.#pos += 1;
      const value = this.#parseValue(entry.rest, line, indent, true);
      if (entry.key === '<<') {
        merges.push({ value, line: line.number });
      } else if (entry.key === '__proto__' || Object.hasOwn(entries, entry.key)) {
        throw new YamlSubsetError(line.number, `duplicate or reserved key ${entry.key}`);
      } else {
        entries[entry.key] = value;
      }
    }
    return merges.length === 0 ? entries : applyMerges(entries, merges);
  }

  #parseSequence(indent: number): YamlValue[] {
    const items: YamlValue[] = [];
    for (
      let line = this.#peek();
      line !== undefined && line.indent >= indent;
      line = this.#peek()
    ) {
      if (line.indent > indent) throw new YamlSubsetError(line.number, 'unexpected indentation');
      if (!isSequenceItem(line.text)) break;
      const rest = line.text.slice(1).trimStart();
      if (rest !== '' && splitEntry(rest, line.number) !== undefined) {
        // A mapping that starts on the dash line: read that line again as its first key, at the
        // column of the key, so the next keys (indented to that column) join the same mapping.
        const column = indent + line.text.length - rest.length;
        this.#lines[this.#pos] = { ...line, indent: column, text: rest };
        items.push(this.#parseMapping(column));
      } else {
        this.#pos += 1;
        items.push(this.#parseValue(rest, line, indent, false));
      }
    }
    return items;
  }

  /**
   * The value after `key:` or `- ` on `line`: inline, or the block on the next, deeper lines. Only a
   * mapping value may be a sequence written at the indent of its key.
   */
  #parseValue(rest: string, line: Line, indent: number, isMappingValue: boolean): YamlValue {
    let text = rest;
    let anchor: string | undefined;
    const anchored = /^&(\S+)(?:\s+|$)/.exec(text);
    if (anchored?.[1]) {
      anchor = anchored[1];
      if (!ANCHOR_NAME.test(anchor)) throw new YamlSubsetError(line.number, `bad anchor ${anchor}`);
      text = text.slice(anchored[0].length);
    }
    let value: YamlValue;
    if (line.block !== undefined) {
      const header = /^([|>])([-+]?)$/.exec(text);
      if (!header) throw new YamlSubsetError(line.number, `bad block scalar header: ${text}`);
      value = blockScalarValue(header[1] as '|' | '>', header[2] ?? '', line.block, line.number);
    } else if (text !== '') {
      value = this.#parseInline(text, line.number);
    } else {
      const next = this.#peek();
      if (next !== undefined && next.indent > indent) {
        value = this.#parseNode(next.indent);
      } else if (
        isMappingValue &&
        next !== undefined &&
        next.indent === indent &&
        isSequenceItem(next.text)
      ) {
        // `key:` followed by `- item` lines at the same indent as the key.
        value = this.#parseSequence(indent);
      } else {
        value = null;
      }
    }
    if (anchor !== undefined) this.#anchors.set(anchor, value);
    return value;
  }

  #parseInline(text: string, line: number): YamlValue {
    if (text.startsWith('*')) {
      const name = text.slice(1);
      const value = this.#anchors.get(name);
      if (!ANCHOR_NAME.test(name) || value === undefined) {
        throw new YamlSubsetError(line, `unknown alias ${text}`);
      }
      return value;
    }
    if (text.startsWith('[')) {
      return splitFlowItems(text, line).map((item) => this.#parseInline(item, line));
    }
    if (/^[{|>!&@`%]/.test(text)) {
      throw new YamlSubsetError(
        line,
        `unsupported YAML (flow mapping, block scalar, tag): ${text}`,
      );
    }
    return parseScalar(text, line);
  }
}

/**
 * The value of a block scalar. `|` keeps the line breaks; `>` folds the lines of a paragraph into one
 * line (more indented lines keep their breaks). Chomping: clip (one final line break, the default),
 * `-` strip (none), `+` keep (all).
 */
function blockScalarValue(style: '|' | '>', chomp: string, lines: string[], line: number): string {
  const first = lines.find((text) => text.trim() !== '');
  if (first === undefined) return chomp === '+' ? '\n'.repeat(lines.length) : '';
  const indent = (/^ */.exec(first)?.[0] ?? '').length;
  const content = lines.map((text) => {
    if (text.trim() === '') return '';
    if ((/^ */.exec(text)?.[0] ?? '').length < indent) {
      throw new YamlSubsetError(line, 'a line of the block scalar is indented less than its first');
    }
    return text.slice(indent);
  });
  let trailing = 0;
  while (content.at(-1) === '') {
    content.pop();
    trailing += 1;
  }
  const text = style === '|' ? content.join('\n') : fold(content);
  if (chomp === '-') return text;
  if (chomp === '+') return `${text}\n${'\n'.repeat(trailing)}`;
  return `${text}\n`;
}

/** Folding of `>`: a line break between two lines of text becomes a space, an empty line a break. */
function fold(lines: string[]): string {
  let out = lines[0] ?? '';
  for (let i = 1; i < lines.length; i += 1) {
    const current = lines[i] as string;
    const previous = lines[i - 1] as string;
    if (current === '') out += '\n';
    else if (previous === '') out += current;
    else if (current.startsWith(' ') || previous.startsWith(' ')) out += `\n${current}`;
    else out += ` ${current}`;
  }
  return out;
}

/** `<<` merges: keys written in the mapping win, then the first merged mapping, then the next. */
function applyMerges(entries: YamlMap, merges: { value: YamlValue; line: number }[]): YamlMap {
  const sources: YamlMap[] = [];
  for (const { value, line } of merges) {
    const list = Array.isArray(value) ? value : [value];
    for (const item of list) {
      if (!isYamlMap(item)) throw new YamlSubsetError(line, '<< needs a mapping or a list of them');
      sources.push(item);
    }
  }
  const merged: YamlMap = {};
  for (const source of sources.reverse()) Object.assign(merged, source);
  return Object.assign(merged, entries);
}
