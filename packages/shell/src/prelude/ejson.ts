// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BinaryValue,
  BSONRegExpValue,
  BSONSymbolValue,
  CANONICAL,
  CodeValue,
  DBPointerValue,
  DBRefValue,
  Decimal128Value,
  DoubleValue,
  LongValue,
  MaxKeyValue,
  MinKeyValue,
  Nested,
  ObjectIdValue,
  TimestampValue,
  dateFromMs,
  doubleText,
  isBsonClassValue,
  regexOptions,
} from './bson';

/*
 * Canonical Extended JSON in the shell, written and read without the `bson`
 * package. Values leave the shell this way and come back this way, so every
 * BSON type is kept:
 * - a whole-number double reads as `Double(…)`, so writing it back does not
 *   turn it into an Int32
 * - an Int64 reads as `NumberLong(…)`, a Decimal128 as its text
 * - a regular expression reads as a JavaScript RegExp only when its pattern
 *   text survives unchanged and JavaScript has its options; otherwise as a
 *   `BSONRegExp`
 * - a date JavaScript cannot hold reads as `LongDate(…)`
 *
 * Only data can be written: plain objects, arrays, scalars, Dates, RegExps and
 * the shell's BSON values. Anything else (functions, maps, class instances,
 * cycles, nesting deeper than BSON allows) is not data.
 */

/** BSON allows documents nested 100 deep. */
const MAX_DEPTH = 100;
const INT32_MIN = -(2 ** 31);
const INT32_MAX = 2 ** 31 - 1;
const JS_REGEX_OPTIONS = 'imsu';

export class NotData extends Error {}
export class TooLarge extends Error {}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

class Writer {
  private readonly parts: string[] = [];
  private length = 0;

  constructor(private readonly limit: number) {}

  write(text: string): void {
    this.length += text.length;
    if (this.length > this.limit) throw new TooLarge();
    this.parts.push(text);
  }

  text(): string {
    return this.parts.join('');
  }
}

function writeNumber(value: number, out: Writer): void {
  if (
    Number.isInteger(value) &&
    value >= INT32_MIN &&
    value <= INT32_MAX &&
    !Object.is(value, -0)
  ) {
    out.write(`{"$numberInt":"${value}"}`);
  } else {
    out.write(`{"$numberDouble":"${doubleText(value)}"}`);
  }
}

/** A BSON value's wrapper: plain JSON, except values marked as nested. */
function writeWrapper(wrapper: unknown, out: Writer, depth: number, seen: Set<object>): void {
  if (wrapper instanceof Nested) return writeValue(wrapper.value, out, depth, seen);
  if (typeof wrapper !== 'object' || wrapper === null) return out.write(JSON.stringify(wrapper));
  out.write('{');
  Object.entries(wrapper).forEach(([key, item], index) => {
    out.write(`${index === 0 ? '' : ','}${JSON.stringify(key)}:`);
    writeWrapper(item, out, depth, seen);
  });
  out.write('}');
}

function writeValue(value: unknown, out: Writer, depth: number, seen: Set<object>): void {
  switch (typeof value) {
    case 'string':
      return out.write(JSON.stringify(value));
    case 'boolean':
      return out.write(String(value));
    case 'number':
      return writeNumber(value, out);
    case 'bigint':
      return writeValue(new LongValue(value), out, depth, seen);
    case 'undefined':
      return out.write('{"$undefined":true}');
    case 'function':
    case 'symbol':
      throw new NotData();
  }
  if (value === null) return out.write('null');
  const object = value as object;
  if (object instanceof Date) {
    const ms = object.getTime();
    if (Number.isNaN(ms)) throw new NotData();
    return out.write(`{"$date":{"$numberLong":"${ms}"}}`);
  }
  if (object instanceof RegExp) {
    return writeWrapper(
      { $regularExpression: { pattern: object.source, options: regexOptions(object) } },
      out,
      depth,
      seen,
    );
  }
  if (isBsonClassValue(object)) return writeWrapper(object[CANONICAL](), out, depth, seen);

  const isArray = Array.isArray(object);
  if (!isArray && !isPlainObject(object)) throw new NotData();
  if (seen.has(object) || depth >= MAX_DEPTH) throw new NotData();
  seen.add(object);
  try {
    if (isArray) {
      out.write('[');
      for (let index = 0; index < object.length; index += 1) {
        if (index > 0) out.write(',');
        writeValue((object as unknown[])[index], out, depth + 1, seen);
      }
      return out.write(']');
    }
    out.write('{');
    Object.keys(object).forEach((key, index) => {
      out.write(`${index === 0 ? '' : ','}${JSON.stringify(key)}:`);
      writeValue(object[key], out, depth + 1, seen);
    });
    return out.write('}');
  } finally {
    seen.delete(object);
  }
}

/**
 * The canonical Extended JSON for a value, at most `limit` characters.
 * Throws NotData for anything that is not data, TooLarge past the limit.
 */
export function toCanonical(value: unknown, limit: number): string {
  const out = new Writer(limit);
  writeValue(value, out, 0, new Set());
  return out.text();
}

// Reading --------------------------------------------------------------------

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const isObject = (value: Json | undefined): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function hasExactly(object: JsonObject, ...keys: string[]): boolean {
  const own = Object.keys(object);
  return own.length === keys.length && keys.every((key, index) => own[index] === key);
}

function text(value: Json | undefined, what: string): string {
  if (typeof value !== 'string') throw new TypeError(`Extended JSON: ${what} must be text.`);
  return value;
}

function readDouble(value: string): number | DoubleValue {
  const number = Number(value);
  if (Number.isNaN(number) && value !== 'NaN') {
    throw new TypeError('Extended JSON: $numberDouble is not a number.');
  }
  // A whole number would be written back as an Int32: keep it a double.
  return Number.isInteger(number) && !Object.is(number, -0) ? new DoubleValue(number) : number;
}

function readRegex(pattern: string, options: string): RegExp | BSONRegExpValue {
  if ([...options].every((option) => JS_REGEX_OPTIONS.includes(option))) {
    try {
      const regex = new RegExp(pattern, options);
      if (regex.source === pattern) return regex;
    } catch {
      // A pattern JavaScript cannot compile stays a BSONRegExp.
    }
  }
  return new BSONRegExpValue(pattern, options);
}

/** A `$`-wrapper of the Extended JSON spec, or undefined for an ordinary document. */
function readWrapper(object: JsonObject): { value: unknown } | undefined {
  const [first] = Object.keys(object);
  if (first === undefined || !first.startsWith('$')) return undefined;
  const value = object[first];
  const one = Object.keys(object).length === 1;

  if (one) {
    switch (first) {
      case '$oid':
        return { value: new ObjectIdValue(text(value, '$oid')) };
      case '$numberInt': {
        const number = Number(text(value, '$numberInt'));
        if (!Number.isInteger(number)) throw new TypeError('Extended JSON: bad $numberInt.');
        return { value: number };
      }
      case '$numberLong':
        return { value: new LongValue(text(value, '$numberLong')) };
      case '$numberDouble':
        return { value: readDouble(text(value, '$numberDouble')) };
      case '$numberDecimal':
        return { value: new Decimal128Value(text(value, '$numberDecimal')) };
      case '$symbol':
        return { value: new BSONSymbolValue(text(value, '$symbol')) };
      case '$code':
        return { value: new CodeValue(text(value, '$code')) };
      case '$minKey':
        return { value: new MinKeyValue() };
      case '$maxKey':
        return { value: new MaxKeyValue() };
      case '$undefined':
        return { value: undefined };
      case '$date': {
        if (isObject(value) && hasExactly(value, '$numberLong')) {
          return { value: dateFromMs(BigInt(text(value['$numberLong'], '$date'))) };
        }
        if (typeof value === 'string') return { value: new Date(value) };
        break;
      }
      case '$binary': {
        if (isObject(value) && hasExactly(value, 'base64', 'subType')) {
          const subtype = Number.parseInt(text(value['subType'], 'subType'), 16);
          return { value: new BinaryValue(subtype, text(value['base64'], 'base64')) };
        }
        break;
      }
      case '$regularExpression': {
        if (isObject(value) && hasExactly(value, 'pattern', 'options')) {
          const pattern = text(value['pattern'], 'pattern');
          return { value: readRegex(pattern, text(value['options'], 'options')) };
        }
        break;
      }
      case '$timestamp': {
        if (isObject(value) && hasExactly(value, 't', 'i')) {
          return { value: new TimestampValue(Number(value['t']), Number(value['i'])) };
        }
        break;
      }
      case '$dbPointer': {
        if (isObject(value) && hasExactly(value, '$ref', '$id')) {
          const oid = read(value['$id'] ?? null);
          if (oid instanceof ObjectIdValue) {
            return { value: new DBPointerValue(text(value['$ref'], '$ref'), oid) };
          }
        }
        break;
      }
    }
  }
  if (hasExactly(object, '$code', '$scope') && isObject(object['$scope'])) {
    const scope = read(object['$scope']) as Record<string, unknown>;
    return { value: new CodeValue(text(object['$code'], '$code'), scope) };
  }
  // A DBRef in canonical form: exactly $ref, $id and maybe $db, in that order.
  if (hasExactly(object, '$ref', '$id') || hasExactly(object, '$ref', '$id', '$db')) {
    const db = object['$db'];
    if (typeof object['$ref'] === 'string' && (db === undefined || typeof db === 'string')) {
      return { value: new DBRefValue(object['$ref'], read(object['$id'] ?? null), db) };
    }
  }
  return undefined;
}

function read(json: Json): unknown {
  if (Array.isArray(json)) return json.map(read);
  if (!isObject(json)) return json;
  const wrapped = readWrapper(json);
  if (wrapped) return wrapped.value;
  const document: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(json)) {
    // defineProperty, so a field named __proto__ stays a field.
    Object.defineProperty(document, key, {
      value: read(item),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return document;
}

/** The value for canonical Extended JSON text. */
export function fromCanonical(json: string): unknown {
  return read(JSON.parse(json) as Json);
}
