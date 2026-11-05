// SPDX-License-Identifier: GPL-3.0-or-later

import { MAX_BSON_DEPTH } from '../bson/decode';
import type { BsonDocument, BsonValue } from '../ejson/value';
import type { QueryErrorCode, QueryParseResult } from '../query/errors';
import { doubleText, integerValue } from '../query/scalars';
import { fromWrapper } from '../query/wrappers';

/*
 * Reads a document from a file. Files are not typed by a person, and may
 * come from anyone: this is strict JSON with Extended JSON wrappers, and
 * none of what the query parser allows for people (comments, single quotes,
 * unquoted keys, trailing commas, shell helpers, `new Date()`).
 *
 * Values that BSON could not hold as written are refused, never changed: a
 * number too large for its type, a NUL in a key, half a surrogate pair.
 */

const INTEGER = /^-?(?:0|[1-9]\d*)$/;
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const FIRST_PRINTABLE = 0x20;

const SIMPLE_ESCAPES = new Map([
  ['"', '"'],
  ['\\', '\\'],
  ['/', '/'],
  ['b', '\b'],
  ['f', '\f'],
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
]);

const isHighSurrogate = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLowSurrogate = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

class Failure extends Error {
  constructor(
    readonly code: QueryErrorCode,
    readonly offset: number,
  ) {
    super(code);
  }
}

class StrictParser {
  private pos = 0;

  constructor(private readonly text: string) {}

  document(): BsonDocument {
    this.skipSpace();
    const start = this.pos;
    if (this.text.charAt(start) !== '{') throw new Failure('notADocument', start);
    const value = this.object(0);
    if (value.type !== 'document') throw new Failure('notADocument', start);
    this.skipSpace();
    if (this.pos < this.text.length) throw new Failure('trailingInput', this.pos);
    return value;
  }

  /** A whole text that is one value of any type, as a CSV cell may be. */
  whole(): BsonValue {
    const value = this.value(0);
    this.skipSpace();
    if (this.pos < this.text.length) throw new Failure('trailingInput', this.pos);
    return value;
  }

  private skipSpace(): void {
    for (; this.pos < this.text.length; this.pos++) {
      const char = this.text.charAt(this.pos);
      if (char !== ' ' && char !== '\n' && char !== '\r' && char !== '\t') return;
    }
  }

  private expect(char: string): void {
    this.skipSpace();
    if (this.pos >= this.text.length) throw new Failure('unexpectedEnd', this.pos);
    if (this.text.charAt(this.pos) !== char) throw new Failure('unexpectedToken', this.pos);
    this.pos += 1;
  }

  /** After an item: true when a comma says another follows, false at the closing bracket. */
  private more(close: string): boolean {
    this.skipSpace();
    if (this.pos >= this.text.length) throw new Failure('unexpectedEnd', this.pos);
    const char = this.text.charAt(this.pos);
    if (char !== ',' && char !== close) throw new Failure('unexpectedToken', this.pos);
    this.pos += 1;
    return char === ',';
  }

  private value(depth: number): BsonValue {
    this.skipSpace();
    if (this.pos >= this.text.length) throw new Failure('unexpectedEnd', this.pos);
    const char = this.text.charAt(this.pos);
    if (char === '{') return this.object(depth + 1);
    if (char === '[') return this.array(depth + 1);
    if (char === '"') return { type: 'string', value: this.string() };
    if (char === '-' || (char >= '0' && char <= '9')) return this.number();
    if (this.text.startsWith('true', this.pos))
      return this.literal(4, { type: 'boolean', value: true });
    if (this.text.startsWith('false', this.pos)) {
      return this.literal(5, { type: 'boolean', value: false });
    }
    if (this.text.startsWith('null', this.pos)) return this.literal(4, { type: 'null' });
    throw new Failure('unexpectedToken', this.pos);
  }

  private literal(length: number, value: BsonValue): BsonValue {
    this.pos += length;
    return value;
  }

  private nest(depth: number): void {
    if (depth > MAX_BSON_DEPTH) throw new Failure('tooDeep', this.pos);
  }

  private object(depth: number): BsonValue {
    this.nest(depth);
    const start = this.pos;
    this.pos += 1; // {
    const fields: [string, BsonValue][] = [];
    const seen = new Set<string>();
    this.skipSpace();
    if (this.text.charAt(this.pos) === '}') {
      this.pos += 1;
      return { type: 'document', fields };
    }
    do {
      this.skipSpace();
      if (this.pos >= this.text.length) throw new Failure('unexpectedEnd', this.pos);
      const keyStart = this.pos;
      if (this.text.charAt(keyStart) !== '"') throw new Failure('unexpectedToken', keyStart);
      const key = this.string();
      if (key.includes('\0')) throw new Failure('invalidEscape', keyStart);
      if (seen.has(key)) throw new Failure('duplicateKey', keyStart);
      seen.add(key);
      this.expect(':');
      fields.push([key, this.value(depth)]);
    } while (this.more('}'));

    const wrapped = fromWrapper(fields, true);
    if (typeof wrapped === 'string') throw new Failure(wrapped, start);
    if (wrapped?.type === 'regex' && `${wrapped.pattern}${wrapped.options}`.includes('\0')) {
      throw new Failure('invalidExtendedJson', start);
    }
    return wrapped ?? { type: 'document', fields };
  }

  private array(depth: number): BsonValue {
    this.nest(depth);
    this.pos += 1; // [
    const items: BsonValue[] = [];
    this.skipSpace();
    if (this.text.charAt(this.pos) === ']') {
      this.pos += 1;
      return { type: 'array', items };
    }
    do {
      items.push(this.value(depth));
    } while (this.more(']'));
    return { type: 'array', items };
  }

  private string(): string {
    const { text } = this;
    const start = this.pos;
    let at = start + 1;
    let out = '';
    let from = at;
    for (;;) {
      if (at >= text.length) throw new Failure('unterminatedString', start);
      const unit = text.charCodeAt(at);
      if (unit === QUOTE) {
        this.pos = at + 1;
        return out + text.slice(from, at);
      }
      if (unit < FIRST_PRINTABLE) throw new Failure('unterminatedString', at);
      if (unit === BACKSLASH) {
        out += text.slice(from, at);
        this.pos = at;
        out += this.escape();
        at = this.pos;
        from = at;
      } else {
        at += 1;
      }
    }
  }

  private hexUnit(at: number): number {
    const hex = this.text.slice(at, at + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Failure('invalidEscape', at);
    return parseInt(hex, 16);
  }

  /** One escape, leaving `pos` after it. Half a surrogate pair has no UTF-8 form: refused. */
  private escape(): string {
    const start = this.pos;
    const char = this.text.charAt(start + 1);
    const simple = SIMPLE_ESCAPES.get(char);
    if (simple !== undefined) {
      this.pos = start + 2;
      return simple;
    }
    if (char !== 'u') throw new Failure('invalidEscape', start);
    const unit = this.hexUnit(start + 2);
    this.pos = start + 6;
    if (isLowSurrogate(unit)) throw new Failure('invalidEscape', start);
    if (!isHighSurrogate(unit)) return String.fromCharCode(unit);
    if (!this.text.startsWith('\\u', this.pos)) throw new Failure('invalidEscape', start);
    const low = this.hexUnit(this.pos + 2);
    if (!isLowSurrogate(low)) throw new Failure('invalidEscape', start);
    this.pos += 6;
    return String.fromCharCode(unit, low);
  }

  private number(): BsonValue {
    const start = this.pos;
    let at = start;
    for (; at < this.text.length; at++) {
      const char = this.text.charAt(at);
      const part = (char >= '0' && char <= '9') || '+-.eE'.includes(char);
      if (!part) break;
    }
    const literal = this.text.slice(start, at);
    if (!NUMBER.test(literal)) throw new Failure('invalidNumber', start);
    this.pos = at;
    if (INTEGER.test(literal)) {
      const value = integerValue(literal);
      // Too large for an Int64: as a double it would be rounded.
      if (value.type === 'double' && literal !== '-0') throw new Failure('invalidNumber', start);
      return value;
    }
    const value = Number(literal);
    if (!Number.isFinite(value)) throw new Failure('invalidNumber', start);
    return { type: 'double', value: doubleText(value) };
  }
}

function parsed<T>(read: () => T): QueryParseResult<T> {
  try {
    return { ok: true, value: read() };
  } catch (error: unknown) {
    if (error instanceof Failure) {
      return { ok: false, error: { code: error.code, offset: error.offset, length: 1 } };
    }
    throw error;
  }
}

/** Reads one document of a JSON file. Errors carry a code and an offset, never text. */
export function parseJsonFileDocument(text: string): QueryParseResult<BsonDocument> {
  return parsed(() => new StrictParser(text).document());
}

/** Reads one value of any type, by the same rules. */
export function parseJsonFileValue(text: string): QueryParseResult<BsonValue> {
  return parsed(() => new StrictParser(text).whole());
}
