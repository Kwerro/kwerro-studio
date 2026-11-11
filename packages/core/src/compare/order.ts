// SPDX-License-Identifier: GPL-3.0-or-later

import { base64ToBytes } from '../ejson/base64';
import type { BsonType, BsonValue } from '../ejson/value';
import { compareNumbers, isBsonNumber } from './numbers';

/**
 * BSON's sort order, as the server sorts `_id` with the simple collation:
 * types in the server's canonical order first, then values. Compare uses it
 * to merge two sides sorted by `_id`; it checks every step against it, so a
 * difference from the server stops a compare instead of misreporting it.
 */

/** The server's canonical type order (numbers together, strings with symbols). */
const TYPE_RANK: Record<BsonType, number> = {
  minKey: -1,
  undefined: 0,
  null: 5,
  int32: 10,
  int64: 10,
  double: 10,
  decimal128: 10,
  string: 15,
  symbol: 15,
  document: 20,
  array: 25,
  binary: 30,
  objectId: 35,
  boolean: 40,
  date: 45,
  timestamp: 47,
  regex: 50,
  dbPointer: 55,
  code: 60,
  maxKey: 127,
};

/** Code with a scope ranks after code without one. */
const rankOf = (value: BsonValue): number =>
  value.type === 'code' && value.scope ? 65 : TYPE_RANK[value.type];

function compareBytes(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return Math.sign(a.length - b.length);
}

/**
 * Strings compare by their UTF-8 bytes, as the simple collation does. UTF-8
 * keeps code point order, so code points are compared (not UTF-16 units,
 * which order characters above U+FFFF before U+E000–U+FFFF).
 */
export function compareStrings(a: string, b: string): number {
  if (a === b) return 0;
  const left = [...a];
  const right = [...b];
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i]?.codePointAt(0) ?? 0) - (right[i]?.codePointAt(0) ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return Math.sign(left.length - right.length);
}

const sign = (n: bigint): number => (n < 0n ? -1 : n > 0n ? 1 : 0);

function compareFields(a: [string, BsonValue][], b: [string, BsonValue][]): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const [nameA, valueA] = a[i] as [string, BsonValue];
    const [nameB, valueB] = b[i] as [string, BsonValue];
    const byType = Math.sign(rankOf(valueA) - rankOf(valueB));
    if (byType !== 0) return byType;
    const byName = compareStrings(nameA, nameB);
    if (byName !== 0) return byName;
    const byValue = compareBson(valueA, valueB);
    if (byValue !== 0) return byValue;
  }
  return Math.sign(a.length - b.length);
}

/** Orders two BSON values as the server does; 0 when the server sees them as equal. */
export function compareBson(a: BsonValue, b: BsonValue): number {
  const byType = Math.sign(rankOf(a) - rankOf(b));
  if (byType !== 0) return byType;
  if (isBsonNumber(a) && isBsonNumber(b)) return compareNumbers(a, b);
  switch (a.type) {
    case 'minKey':
    case 'maxKey':
    case 'null':
    case 'undefined':
      return 0;
    case 'string':
    case 'symbol':
      return compareStrings(a.value, (b as { value: string }).value);
    case 'document':
      return compareFields(a.fields, (b as typeof a).fields);
    case 'array': {
      const other = (b as typeof a).items;
      return compareFields(
        a.items.map((item, i) => [String(i), item]),
        other.map((item, i) => [String(i), item]),
      );
    }
    case 'binary': {
      const other = b as typeof a;
      const left = base64ToBytes(a.base64);
      const right = base64ToBytes(other.base64);
      if (left.length !== right.length) return Math.sign(left.length - right.length);
      const bySubtype = Math.sign(parseInt(a.subType, 16) - parseInt(other.subType, 16));
      return bySubtype !== 0 ? bySubtype : compareBytes(left, right);
    }
    case 'objectId':
      // Lower-case hex of equal length orders as the bytes do.
      return compareStrings(a.hex.toLowerCase(), (b as typeof a).hex.toLowerCase());
    case 'boolean':
      return Number(a.value) - Number((b as typeof a).value);
    case 'date':
      return sign(BigInt(a.ms) - BigInt((b as typeof a).ms));
    case 'timestamp': {
      const other = b as typeof a;
      return Math.sign(a.t - other.t) || Math.sign(a.i - other.i);
    }
    case 'regex': {
      const other = b as typeof a;
      return compareStrings(a.pattern, other.pattern) || compareStrings(a.options, other.options);
    }
    case 'dbPointer': {
      const other = b as typeof a;
      return compareStrings(a.ref, other.ref) || compareBson(a.id, other.id);
    }
    case 'code': {
      const other = b as typeof a;
      const byCode = compareStrings(a.code, other.code);
      if (byCode !== 0 || !a.scope || !other.scope) return byCode;
      return compareBson(a.scope, other.scope);
    }
    default:
      // Numbers were handled above; every other type is listed.
      return 0;
  }
}
