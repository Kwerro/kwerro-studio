// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonDocument, BsonValue } from '../ejson/value';
import { compareNumbers, isBsonNumber } from './numbers';

/** How two documents are compared. Both default to the strict side for types, not for order. */
export interface CompareOptions {
  /** Whether `{ a, b }` and `{ b, a }` differ. Off by default: drivers reorder keys freely. */
  keyOrder: boolean;
  /** Whether Int32 1 and Double 1.0 differ. On by default: type drift is worth seeing. */
  numberTypes: boolean;
}

export const DEFAULT_COMPARE_OPTIONS: CompareOptions = { keyOrder: false, numberTypes: true };

/**
 * What changed at a path:
 * - `added` / `removed`: the field (or array item) is only on the right / left;
 * - `changed`: same type, another value;
 * - `type`: another type (and value);
 * - `typeOnly`: numbers of another type with the same value (1 and 1.0);
 * - `order`: the same fields in another order (only when key order counts).
 */
export const fieldChangeKinds = [
  'added',
  'removed',
  'changed',
  'type',
  'typeOnly',
  'order',
] as const;
export type FieldChangeKind = (typeof fieldChangeKinds)[number];

export interface FieldChange {
  /** Field names and array indexes from the top; `[]` is the document itself. */
  path: string[];
  change: FieldChangeKind;
}

/** The most changes listed for one document; the rest are counted as `more`. */
export const MAX_FIELD_CHANGES = 50;

const sortedFlags = (flags: string): string => [...flags].sort().join('');

function firstOf(document: BsonDocument): Map<string, BsonValue> {
  const fields = new Map<string, BsonValue>();
  for (const [name, value] of document.fields) if (!fields.has(name)) fields.set(name, value);
  return fields;
}

/** Whether two values are the same under the options. */
export function sameUnder(a: BsonValue, b: BsonValue, options: CompareOptions): boolean {
  if (isBsonNumber(a) && isBsonNumber(b)) {
    if (!options.numberTypes) return compareNumbers(a, b) === 0;
    if (a.type !== b.type) return false;
    // NaN is the same as NaN; otherwise canonical text is the value.
    return a.value === b.value || (compareNumbers(a, b) === 0 && /nan/i.test(a.value));
  }
  if (a.type !== b.type) return false;
  switch (a.type) {
    case 'document': {
      const other = b as typeof a;
      if (a.fields.length !== other.fields.length) return false;
      if (options.keyOrder) {
        return a.fields.every(([name, value], i) => {
          const [otherName, otherValue] = other.fields[i] as [string, BsonValue];
          return name === otherName && sameUnder(value, otherValue, options);
        });
      }
      const right = firstOf(other);
      return a.fields.every(([name, value]) => {
        const match = right.get(name);
        return match !== undefined && sameUnder(value, match, options);
      });
    }
    case 'array': {
      const other = (b as typeof a).items;
      return (
        a.items.length === other.length &&
        a.items.every((item, i) => sameUnder(item, other[i] as BsonValue, options))
      );
    }
    case 'string':
    case 'symbol':
    case 'boolean':
      return a.value === (b as typeof a).value;
    case 'objectId':
      return a.hex.toLowerCase() === (b as typeof a).hex.toLowerCase();
    case 'date':
      return BigInt(a.ms) === BigInt((b as typeof a).ms);
    case 'binary': {
      const other = b as typeof a;
      return a.subType.toLowerCase() === other.subType.toLowerCase() && a.base64 === other.base64;
    }
    case 'regex': {
      const other = b as typeof a;
      return a.pattern === other.pattern && sortedFlags(a.options) === sortedFlags(other.options);
    }
    case 'timestamp': {
      const other = b as typeof a;
      return a.t === other.t && a.i === other.i;
    }
    case 'code': {
      const other = b as typeof a;
      if (a.code !== other.code || Boolean(a.scope) !== Boolean(other.scope)) return false;
      return !a.scope || !other.scope || sameUnder(a.scope, other.scope, options);
    }
    case 'dbPointer': {
      const other = b as typeof a;
      return a.ref === other.ref && sameUnder(a.id, other.id, options);
    }
    default:
      // minKey, maxKey, null, undefined: the type is the value.
      return true;
  }
}

class Changes {
  readonly list: FieldChange[] = [];
  more = 0;

  add(path: string[], change: FieldChangeKind): void {
    if (this.list.length < MAX_FIELD_CHANGES) this.list.push({ path, change });
    else this.more += 1;
  }
}

function diffValues(
  path: string[],
  a: BsonValue,
  b: BsonValue,
  options: CompareOptions,
  changes: Changes,
): void {
  if (sameUnder(a, b, options)) return;
  if (a.type === 'document' && b.type === 'document') {
    const left = firstOf(a);
    const right = firstOf(b);
    const before = changes.list.length + changes.more;
    for (const [name, value] of left) {
      const match = right.get(name);
      if (match === undefined) changes.add([...path, name], 'removed');
      else diffValues([...path, name], value, match, options, changes);
    }
    for (const name of right.keys()) if (!left.has(name)) changes.add([...path, name], 'added');
    // Nothing inside differs: only the order of the fields does.
    if (changes.list.length + changes.more === before) changes.add(path, 'order');
    return;
  }
  if (a.type === 'array' && b.type === 'array') {
    const length = Math.max(a.items.length, b.items.length);
    for (let i = 0; i < length; i += 1) {
      const left = a.items[i];
      const right = b.items[i];
      if (right === undefined) changes.add([...path, String(i)], 'removed');
      else if (left === undefined) changes.add([...path, String(i)], 'added');
      else diffValues([...path, String(i)], left, right, options, changes);
    }
    return;
  }
  if (isBsonNumber(a) && isBsonNumber(b) && a.type !== b.type) {
    changes.add(path, compareNumbers(a, b) === 0 ? 'typeOnly' : 'type');
    return;
  }
  changes.add(path, a.type === b.type ? 'changed' : 'type');
}

/**
 * The fields that differ between two versions of a document, at most
 * MAX_FIELD_CHANGES of them. Arrays are compared position by position: an
 * item moved shows as changes at each position, not as a move. Empty when
 * the documents are the same under the options.
 */
export function compareDocuments(
  left: BsonDocument,
  right: BsonDocument,
  options: CompareOptions = DEFAULT_COMPARE_OPTIONS,
): { changes: FieldChange[]; more: number } {
  const changes = new Changes();
  diffValues([], left, right, options, changes);
  return { changes: changes.list, more: changes.more };
}
