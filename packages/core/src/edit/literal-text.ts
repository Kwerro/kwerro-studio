// SPDX-License-Identifier: GPL-3.0-or-later

import { bytesToBase64, base64ToBytes } from '../ejson/base64';
import { uuidText } from '../ejson/format';
import type { BsonValue } from '../ejson/value';
import { keyText } from '../query/format';
import { doubleText } from '../query/scalars';

/*
 * Values as text the query parser reads back to exactly the same value: the
 * shell's notation (`ObjectId("…")`, `NumberLong("…")`, `ISODate("…")`),
 * with Extended JSON wrappers for the few types it has no helper for. Every
 * type keeps its type: Int32 is a bare integer, Double always has a point or
 * an exponent, Int64 and Decimal128 keep their exact digits.
 */

/** JavaScript dates cover ±100,000,000 days around the epoch; BSON dates reach further. */
const MAX_DATE_MS = 8.64e15;

const LINE_BREAK = /[\n\r\u2028\u2029]/;

const quote = (text: string): string => JSON.stringify(text);

/**
 * Whether a regex pattern reads back unchanged as a `/…/` literal: the
 * parser ends a literal at the first `/` outside a character class.
 */
function literalPatternFits(pattern: string): boolean {
  if (pattern === '' || LINE_BREAK.test(pattern)) return false;
  let inClass = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern.charAt(i);
    if (char === '\\') {
      // A trailing backslash would escape the closing slash.
      if (i === pattern.length - 1) return false;
      i += 1;
    } else if (char === '[') inClass = true;
    else if (char === ']') inClass = false;
    else if (char === '/' && !inClass) return false;
  }
  return true;
}

function binaryText(base64: string, subType: string): string {
  if (subType === '04') {
    const uuid = uuidText(base64);
    if (uuid) return `UUID(${quote(uuid)})`;
  }
  // Normalised, so the text does not depend on how the base64 was padded.
  const normalised = bytesToBase64(base64ToBytes(base64));
  return `BinData(${parseInt(subType, 16)}, ${quote(normalised)})`;
}

function scalarText(value: Exclude<BsonValue, { type: 'document' | 'array' }>): string {
  switch (value.type) {
    case 'string':
      return quote(value.value);
    case 'boolean':
      return String(value.value);
    case 'null':
      return 'null';
    case 'undefined':
      return '{ $undefined: true }';
    case 'objectId':
      return `ObjectId(${quote(value.hex)})`;
    case 'int32':
      return value.value;
    case 'int64':
      return `NumberLong(${quote(value.value)})`;
    case 'double':
      return doubleText(Number(value.value));
    case 'decimal128':
      return `NumberDecimal(${quote(value.value)})`;
    case 'date': {
      const ms = Number(value.ms);
      return Math.abs(ms) <= MAX_DATE_MS
        ? `ISODate(${quote(new Date(ms).toISOString())})`
        : `{ $date: { $numberLong: ${quote(value.ms)} } }`;
    }
    case 'binary':
      return binaryText(value.base64, value.subType);
    case 'regex':
      return literalPatternFits(value.pattern)
        ? `/${value.pattern}/${value.options}`
        : `RegExp(${quote(value.pattern)}, ${quote(value.options)})`;
    case 'timestamp':
      return `Timestamp({ t: ${value.t}, i: ${value.i} })`;
    case 'minKey':
      return 'MinKey()';
    case 'maxKey':
      return 'MaxKey()';
    case 'code':
      return value.scope
        ? `{ $code: ${quote(value.code)}, $scope: ${inlineLiteralText(value.scope)} }`
        : `{ $code: ${quote(value.code)} }`;
    case 'symbol':
      return `{ $symbol: ${quote(value.value)} }`;
    case 'dbPointer':
      return `{ $dbPointer: { $ref: ${quote(value.ref)}, $id: ${inlineLiteralText(value.id)} } }`;
  }
}

function write(value: BsonValue, indent: string | null, depth: number): string {
  if (value.type !== 'document' && value.type !== 'array') return scalarText(value);
  const items =
    value.type === 'document'
      ? value.fields.map(([key, field]) => `${keyText(key)}: ${write(field, indent, depth + 1)}`)
      : value.items.map((item) => write(item, indent, depth + 1));
  const [open, close] = value.type === 'document' ? ['{', '}'] : ['[', ']'];
  if (items.length === 0) return `${open}${close}`;
  if (indent === null) {
    return value.type === 'document' ? `{ ${items.join(', ')} }` : `[${items.join(', ')}]`;
  }
  const inner = indent.repeat(depth + 1);
  return `${open}\n${items.map((item) => inner + item).join(',\n')}\n${indent.repeat(depth)}${close}`;
}

/** A value as indented, editable text that `parseQueryDocument` reads back to the same value. */
export function literalText(value: BsonValue, indent = '  '): string {
  return write(value, indent, 0);
}

/** A value as editable text on one line, e.g. for a field edited in place. */
export function inlineLiteralText(value: BsonValue): string {
  return write(value, null, 0);
}
