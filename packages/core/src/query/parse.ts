// SPDX-License-Identifier: GPL-3.0-or-later

import { QUERY_TEXT_MAX_LENGTH, type Sort } from '@burrowly/shared';
import type { BsonDocument, BsonValue } from '../ejson/value';
import type { QueryErrorCode, QueryParseResult, QuerySyntaxError } from './errors';
import { callHelper, isHelper } from './helpers';
import { doubleText, integerValue, regexOptions } from './scalars';
import { fromWrapper } from './wrappers';

/*
 * Reads the text of a filter, projection or sort: JSON relaxed in the ways
 * people type in a shell (unquoted keys, single quotes, trailing commas,
 * comments), Extended JSON wrappers, regex literals and shell helpers such as
 * ObjectId("…") or ISODate("…") whose arguments are literals.
 *
 * Nothing is evaluated. The grammar has literals only: no identifiers other
 * than the helpers and constants, no operators except a sign before a number,
 * no expressions as arguments. Documents keep their field order, and numbers
 * keep their exact text.
 */

/** How deeply documents and arrays may nest; the server's own limit is 100 too. */
export const QUERY_MAX_DEPTH = 100;
/** The most fields a sort may name (the IPC contract has the same limit). */
export const SORT_MAX_FIELDS = 32;

export interface QueryParseOptions {
  /** The current time in ms, for `new Date()` and `ISODate()` with no argument. */
  now?: () => number;
  /** The longest text accepted; query text by default. Documents being edited are longer. */
  maxLength?: number;
  /**
   * Accept `{ $undefined: true }`, the deprecated BSON undefined. Queries
   * refuse it; a document being edited may hold it in fields left as they are.
   */
  allowUndefined?: boolean;
}

/** Where one top-level field of a document sits in the text. */
export interface FieldSpan {
  key: string;
  keyStart: number;
  keyEnd: number;
  value: BsonValue;
  valueStart: number;
  valueEnd: number;
}

/** Where one stage of a pipeline sits in the text: `{ $operator: body }`. */
export interface StageSpan {
  /** The stage document, from its opening to its closing brace. */
  start: number;
  end: number;
  /** The stage's only field, its operator (such as `$match`) and body. */
  field: FieldSpan;
  document: BsonDocument;
}

/** A pipeline as read: its stages, and where its brackets are. */
export interface PipelineSpan {
  stages: StageSpan[];
  start: number;
  end: number;
}

export class ParseFailure extends Error {
  constructor(readonly detail: QuerySyntaxError) {
    super(detail.code);
  }
}

export const IDENTIFIER_START = /[\p{ID_Start}$_]/u;
export const IDENTIFIER_PART = /[\p{ID_Continue}$_\u200c\u200d]/u;
const WHITESPACE = /[\s\ufeff]/;
const LINE_BREAK = /[\n\r\u2028\u2029]/;

/** Reads query text; `ScriptParser` builds on it for Script mode. */
export class Parser {
  protected pos = 0;
  private depth = 0;
  /** The depth whose documents have their fields recorded in `topFields`. */
  private fieldsDepth = 1;
  /** The fields of the outermost document, recorded for sort validation. */
  readonly topFields: FieldSpan[] = [];

  constructor(
    protected readonly text: string,
    private readonly now: () => number,
    private readonly allowUndefined = false,
  ) {}

  fail(code: QueryErrorCode, start: number, end = start + 1): never {
    const offset = Math.min(start, this.text.length);
    throw new ParseFailure({
      code,
      offset,
      length: Math.max(0, Math.min(end, this.text.length) - offset),
    });
  }

  /** The whole text as one document; empty text is the empty document. */
  document(): BsonDocument {
    this.skipSpace();
    if (this.pos === this.text.length) return { type: 'document', fields: [] };
    const start = this.pos;
    const value = this.value();
    if (value.type !== 'document') this.fail('notADocument', start, this.pos);
    this.skipSpace();
    if (this.pos < this.text.length) this.fail('trailingInput', this.pos, this.text.length);
    return value;
  }

  /** The whole text as one value of any type. */
  wholeValue(): BsonValue {
    this.skipSpace();
    this.expectMore();
    const value = this.value();
    this.skipSpace();
    if (this.pos < this.text.length) this.fail('trailingInput', this.pos, this.text.length);
    return value;
  }

  /** The whole text as one aggregation pipeline. */
  pipeline(): PipelineSpan {
    this.skipSpace();
    this.expectMore();
    const pipeline = this.pipelineStages();
    this.skipSpace();
    if (this.pos < this.text.length) this.fail('trailingInput', this.pos, this.text.length);
    return pipeline;
  }

  /**
   * An aggregation pipeline, `[ { $stage: … }, … ]`, with where each stage
   * sits. Each stage is a document of one field whose name starts with `$`.
   * Which stages exist is left to the server, which knows its own version's.
   */
  protected pipelineStages(): PipelineSpan {
    const start = this.pos;
    if (this.peek() !== '[') this.fail('notAPipeline', start);
    this.nest(start);
    const outerFieldsDepth = this.fieldsDepth;
    this.fieldsDepth = this.depth + 1;
    this.pos += 1; // [
    const stages: StageSpan[] = [];
    this.skipSpace();
    while (this.peek() !== ']') {
      this.expectMore();
      stages.push(this.stage());
      if (!this.separator(']')) break;
    }
    this.pos += 1; // ]
    this.fieldsDepth = outerFieldsDepth;
    this.depth -= 1;
    return { stages, start, end: this.pos };
  }

  private stage(): StageSpan {
    const start = this.pos;
    this.topFields.length = 0;
    const document = this.value();
    const [field, extra] = this.topFields;
    this.topFields.length = 0;
    if (document.type !== 'document' || !field) return this.fail('notAStage', start, this.pos);
    if (extra) this.fail('notAStage', extra.keyStart, extra.keyEnd);
    if (!/^\$[A-Za-z]/.test(field.key)) this.fail('notAStage', field.keyStart, field.keyEnd);
    return { start, end: this.pos, field, document };
  }

  protected peek(offset = 0): string {
    return this.text.charAt(this.pos + offset);
  }

  protected skipSpace(): void {
    while (this.pos < this.text.length) {
      const char = this.peek();
      if (WHITESPACE.test(char)) {
        this.pos += 1;
      } else if (char === '/' && this.peek(1) === '/') {
        while (this.pos < this.text.length && !LINE_BREAK.test(this.peek())) this.pos += 1;
      } else if (char === '/' && this.peek(1) === '*') {
        const end = this.text.indexOf('*/', this.pos + 2);
        if (end === -1) this.fail('unterminatedComment', this.pos, this.text.length);
        this.pos = end + 2;
      } else {
        return;
      }
    }
  }

  protected expectMore(): void {
    if (this.pos >= this.text.length) this.fail('unexpectedEnd', this.text.length);
  }

  private nest(start: number): void {
    this.depth += 1;
    if (this.depth > QUERY_MAX_DEPTH) this.fail('tooDeep', start);
  }

  protected value(): BsonValue {
    this.skipSpace();
    this.expectMore();
    const char = this.peek();
    if (char === '{') return this.object();
    if (char === '[') return this.array();
    if (char === '"' || char === "'") return { type: 'string', value: this.string() };
    if (char === '/') return this.regex();
    if (char === '-' || char === '+' || char === '.' || /\d/.test(char)) return this.number();
    if (IDENTIFIER_START.test(char)) return this.identifier();
    return this.fail('unexpectedToken', this.pos);
  }

  private object(): BsonValue {
    const start = this.pos;
    this.nest(start);
    const outermost = this.depth === this.fieldsDepth;
    this.pos += 1; // {
    const fields: [string, BsonValue][] = [];
    const seen = new Set<string>();
    this.skipSpace();
    while (this.peek() !== '}') {
      this.expectMore();
      const keyStart = this.pos;
      const key = this.key();
      const keyEnd = this.pos;
      if (seen.has(key)) this.fail('duplicateKey', keyStart, keyEnd);
      seen.add(key);
      this.skipSpace();
      this.expectMore();
      if (this.peek() !== ':') this.fail('unexpectedToken', this.pos);
      this.pos += 1;
      this.skipSpace();
      const valueStart = this.pos;
      const value = this.value();
      fields.push([key, value]);
      if (outermost) {
        this.topFields.push({ key, keyStart, keyEnd, value, valueStart, valueEnd: this.pos });
      }
      if (!this.separator('}')) break;
    }
    this.pos += 1; // }
    this.depth -= 1;
    const wrapped = fromWrapper(fields, this.allowUndefined);
    if (typeof wrapped === 'string') this.fail(wrapped, start, this.pos);
    return wrapped ?? { type: 'document', fields };
  }

  private array(): BsonValue {
    this.nest(this.pos);
    this.pos += 1; // [
    const items: BsonValue[] = [];
    this.skipSpace();
    while (this.peek() !== ']') {
      this.expectMore();
      items.push(this.value());
      if (!this.separator(']')) break;
    }
    this.pos += 1; // ]
    this.depth -= 1;
    return { type: 'array', items };
  }

  /**
   * After an item: a comma (perhaps trailing) or the closing bracket.
   * Returns whether another item follows; leaves `pos` on the bracket if not.
   */
  protected separator(close: string): boolean {
    this.skipSpace();
    this.expectMore();
    const char = this.peek();
    if (char === close) return false;
    if (char !== ',') this.fail('unexpectedToken', this.pos);
    this.pos += 1;
    this.skipSpace();
    this.expectMore();
    return this.peek() !== close;
  }

  private key(): string {
    const char = this.peek();
    if (char === '"' || char === "'") return this.string();
    if (IDENTIFIER_START.test(char)) {
      // A dotted path may go unquoted too: { address.city: "Oslo" }, { tags.0: "a" }.
      const start = this.pos;
      this.identifierName();
      while (this.peek() === '.' && IDENTIFIER_PART.test(this.peek(1))) {
        this.pos += 1;
        this.identifierName();
      }
      return this.text.slice(start, this.pos);
    }
    // Plain integers are keys in JavaScript too: { 0: "a" }.
    const digits = /^(?:0|[1-9]\d*)(?![\w$.])/.exec(this.text.slice(this.pos));
    if (digits) {
      this.pos += digits[0].length;
      return digits[0];
    }
    return this.fail('unexpectedToken', this.pos);
  }

  protected identifierName(): string {
    const start = this.pos;
    this.pos += this.peek().length;
    while (this.pos < this.text.length && IDENTIFIER_PART.test(this.peek())) this.pos += 1;
    return this.text.slice(start, this.pos);
  }

  protected string(): string {
    const start = this.pos;
    const quote = this.peek();
    this.pos += 1;
    let out = '';
    for (;;) {
      if (this.pos >= this.text.length) this.fail('unterminatedString', start, this.text.length);
      const char = this.peek();
      if (char === quote) {
        this.pos += 1;
        return out;
      }
      if (char === '\n' || char === '\r') this.fail('unterminatedString', start, this.pos);
      if (char === '\\') {
        out += this.escape();
      } else {
        out += char;
        this.pos += 1;
      }
    }
  }

  /** One escape sequence inside a string, as JavaScript reads it. */
  private escape(): string {
    const start = this.pos;
    this.pos += 1; // backslash
    if (this.pos >= this.text.length) this.fail('unterminatedString', start, this.pos);
    const char = this.peek();
    this.pos += 1;
    switch (char) {
      case 'n':
        return '\n';
      case 't':
        return '\t';
      case 'r':
        return '\r';
      case 'b':
        return '\b';
      case 'f':
        return '\f';
      case 'v':
        return '\v';
      case '0':
        if (/\d/.test(this.peek())) this.fail('invalidEscape', start, this.pos + 1);
        return '\0';
      case 'x': {
        const hex = /^[0-9a-fA-F]{2}/.exec(this.text.slice(this.pos))?.[0];
        if (!hex) this.fail('invalidEscape', start, this.pos);
        this.pos += 2;
        return String.fromCharCode(parseInt(hex, 16));
      }
      case 'u': {
        const braced = /^\{([0-9a-fA-F]{1,6})\}/.exec(this.text.slice(this.pos));
        if (braced?.[1] !== undefined) {
          const code = parseInt(braced[1], 16);
          if (code > 0x10ffff) this.fail('invalidEscape', start, this.pos + braced[0].length);
          this.pos += braced[0].length;
          return String.fromCodePoint(code);
        }
        const hex = /^[0-9a-fA-F]{4}/.exec(this.text.slice(this.pos))?.[0];
        if (!hex) this.fail('invalidEscape', start, this.pos);
        this.pos += 4;
        return String.fromCharCode(parseInt(hex, 16));
      }
      case '\r':
        if (this.peek() === '\n') this.pos += 1;
        return '';
      case '\n':
      case '\u2028':
      case '\u2029':
        return ''; // a line continuation
      default:
        // Octal escapes are not allowed; any other character stands for itself.
        if (/[1-9]/.test(char)) this.fail('invalidEscape', start, this.pos);
        return char;
    }
  }

  private number(): BsonValue {
    const start = this.pos;
    let sign = '';
    if (this.peek() === '-' || this.peek() === '+') {
      sign = this.peek();
      this.pos += 1;
      this.skipSpace();
      this.expectMore();
    }
    const rest = this.text.slice(this.pos);
    if (rest.startsWith('Infinity') && !IDENTIFIER_PART.test(rest.charAt(8))) {
      this.pos += 8;
      return { type: 'double', value: sign === '-' ? '-Infinity' : 'Infinity' };
    }
    const hex = /^0[xX][0-9a-fA-F]+/.exec(rest);
    const decimal = /^(?:(?:0|[1-9]\d*)(\.\d*)?|(\.\d+))([eE][+-]?\d+)?/.exec(rest);
    const match = hex ?? decimal;
    if (!match || match[0] === '') this.fail('invalidNumber', start, this.pos + 1);
    this.pos += match[0].length;
    // `007`, `12abc` or `5n` are not numbers.
    if (/[\w$.]/.test(this.peek())) this.fail('invalidNumber', start, this.pos + 1);
    const literal = match[0];
    const isInteger =
      hex !== null ||
      (decimal?.[1] === undefined && decimal?.[2] === undefined && decimal?.[3] === undefined);
    if (isInteger) {
      const digits = hex ? String(BigInt(literal)) : literal;
      return integerValue(`${sign === '-' ? '-' : ''}${digits}`);
    }
    const value = Number(literal);
    return { type: 'double', value: doubleText(sign === '-' ? -value : value) };
  }

  private regex(): BsonValue {
    const start = this.pos;
    this.pos += 1; // /
    let inClass = false;
    for (;;) {
      if (this.pos >= this.text.length || LINE_BREAK.test(this.peek())) {
        this.fail('unterminatedRegex', start, this.pos);
      }
      const char = this.peek();
      if (char === '\\') {
        this.pos += 2;
        continue;
      }
      if (char === '[') inClass = true;
      else if (char === ']') inClass = false;
      else if (char === '/' && !inClass) break;
      this.pos += 1;
    }
    const pattern = this.text.slice(start + 1, this.pos);
    this.pos += 1; // closing /
    if (pattern === '') this.fail('unterminatedRegex', start, this.pos);
    const flagsStart = this.pos;
    while (this.pos < this.text.length && IDENTIFIER_PART.test(this.peek())) this.pos += 1;
    const options = regexOptions(this.text.slice(flagsStart, this.pos));
    if (options === undefined) this.fail('invalidRegexFlags', flagsStart, this.pos);
    return { type: 'regex', pattern, options };
  }

  private identifier(): BsonValue {
    const start = this.pos;
    let name = this.identifierName();
    let isNew = false;
    switch (name) {
      case 'true':
      case 'false':
        return { type: 'boolean', value: name === 'true' };
      case 'null':
        return { type: 'null' };
      case 'NaN':
        return { type: 'double', value: 'NaN' };
      case 'Infinity':
        return { type: 'double', value: 'Infinity' };
      case 'undefined':
        return this.fail('undefinedNotSupported', start, this.pos);
      case 'new': {
        this.skipSpace();
        this.expectMore();
        if (!IDENTIFIER_START.test(this.peek())) this.fail('unexpectedToken', this.pos);
        isNew = true;
        name = this.identifierName();
      }
    }
    const nameEnd = this.pos;
    if (!isHelper(name))
      this.fail('unknownIdentifier', isNew ? nameEnd - name.length : start, nameEnd);
    this.skipSpace();
    // MinKey and MaxKey may be written without parentheses.
    if (this.peek() !== '(') {
      if ((name === 'MinKey' || name === 'MaxKey') && !isNew) {
        return { type: name === 'MinKey' ? 'minKey' : 'maxKey' };
      }
      return this.fail('unexpectedToken', this.pos);
    }
    const args = this.arguments(start);
    const result = callHelper({ name, isNew, args, now: this.now });
    if (typeof result === 'string') this.fail(result, start, this.pos);
    return result;
  }

  private arguments(start: number): { value: BsonValue; source: string }[] {
    this.nest(start);
    this.pos += 1; // (
    const args: { value: BsonValue; source: string }[] = [];
    this.skipSpace();
    while (this.peek() !== ')') {
      this.expectMore();
      const argStart = this.pos;
      const value = this.value();
      args.push({ value, source: this.text.slice(argStart, this.pos) });
      if (!this.separator(')')) break;
    }
    this.pos += 1; // )
    this.depth -= 1;
    return args;
  }
}

function run<T>(
  text: string,
  options: QueryParseOptions,
  read: (parser: Parser) => T,
): QueryParseResult<T> {
  const maxLength = options.maxLength ?? QUERY_TEXT_MAX_LENGTH;
  if (text.length > maxLength) {
    return {
      ok: false,
      error: { code: 'tooLong', offset: maxLength, length: text.length - maxLength },
    };
  }
  const parser = new Parser(text, options.now ?? Date.now, options.allowUndefined);
  try {
    return { ok: true, value: read(parser) };
  } catch (error: unknown) {
    if (error instanceof ParseFailure) return { ok: false, error: error.detail };
    throw error;
  }
}

/** Reads one value of any type, such as the body of a pipeline stage. */
export function parseQueryValue(
  text: string,
  options: QueryParseOptions = {},
): QueryParseResult<BsonValue> {
  return run(text, options, (parser) => parser.wholeValue());
}

/** Reads an aggregation pipeline, `[ { $stage: … }, … ]`, with where each stage sits. */
export function parseQueryPipeline(
  text: string,
  options: QueryParseOptions = {},
): QueryParseResult<PipelineSpan> {
  return run(text, options, (parser) => parser.pipeline());
}

/** Reads a filter or projection. Empty text is the empty document. */
export function parseQueryDocument(
  text: string,
  options: QueryParseOptions = {},
): QueryParseResult<BsonDocument> {
  return run(text, options, (parser) => parser.document());
}

/**
 * Reads a sort such as `{ age: -1, name: 1 }` into ordered pairs. Directions
 * are 1 or -1; fields may not start with `$`. Empty text is no sort.
 */
export function parseQuerySort(
  text: string,
  options: QueryParseOptions = {},
): QueryParseResult<Sort> {
  return run(text, options, (parser: Parser) => {
    parser.document();
    const fields = parser.topFields;
    const extra = fields[SORT_MAX_FIELDS];
    if (extra) parser.fail('tooManySortFields', extra.keyStart, extra.keyEnd);
    return fields.map(({ key, keyStart, keyEnd, value, valueStart, valueEnd }): Sort[number] => {
      if (key === '' || key.startsWith('$')) parser.fail('invalidSortField', keyStart, keyEnd);
      const direction = sortDirection(value);
      if (direction === undefined) parser.fail('invalidSortDirection', valueStart, valueEnd);
      return [key, direction];
    });
  });
}

function sortDirection(value: BsonValue): 1 | -1 | undefined {
  if (value.type !== 'int32' && value.type !== 'int64' && value.type !== 'double') return undefined;
  const number = Number(value.value);
  return number === 1 ? 1 : number === -1 ? -1 : undefined;
}
