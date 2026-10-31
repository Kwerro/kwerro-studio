// SPDX-License-Identifier: GPL-3.0-or-later

import { base64ToBytes } from '../ejson/base64';
import type { BsonDocument, BsonValue } from '../ejson/value';

/** A step into a value: a field name in a document, or a position in an array. */
export type PathSegment = string | number;

/**
 * One difference between two versions of a document, at the deepest path
 * where they differ. `before` is the value the user started from; it is
 * absent when the field was added.
 */
export type DocumentChange =
  | { kind: 'set'; path: PathSegment[]; value: BsonValue; before?: BsonValue }
  | { kind: 'unset'; path: PathSegment[]; before: BsonValue };

const sameBytes = (a: string, b: string): boolean => {
  if (a === b) return true;
  const left = base64ToBytes(a);
  const right = base64ToBytes(b);
  return left.length === right.length && left.every((byte, i) => byte === right[i]);
};

const sameDouble = (a: string, b: string): boolean => {
  const left = Number(a);
  const right = Number(b);
  // Object.is keeps 0.0 and -0.0 apart and finds NaN equal to itself.
  return Object.is(left, right);
};

/**
 * Whether two values are the same BSON value: the same type and the same
 * value, whatever text they were written as (`1.0` and `1.00` are the same
 * Double; NumberLong("5") and 5 are not the same value). Field order inside
 * documents is ignored, as saving never reorders fields.
 */
export function sameValue(a: BsonValue, b: BsonValue): boolean {
  switch (a.type) {
    case 'document': {
      if (b.type !== 'document' || a.fields.length !== b.fields.length) return false;
      const other = new Map(b.fields);
      return a.fields.every(([key, value]) => {
        const match = other.get(key);
        return match !== undefined && sameValue(value, match);
      });
    }
    case 'array':
      return (
        b.type === 'array' &&
        a.items.length === b.items.length &&
        a.items.every((item, i) => sameValue(item, b.items[i] as BsonValue))
      );
    case 'string':
    case 'symbol':
      return b.type === a.type && a.value === b.value;
    case 'boolean':
      return b.type === 'boolean' && a.value === b.value;
    case 'null':
    case 'undefined':
    case 'minKey':
    case 'maxKey':
      return b.type === a.type;
    case 'objectId':
      return b.type === 'objectId' && a.hex.toLowerCase() === b.hex.toLowerCase();
    case 'int32':
    case 'int64':
      return b.type === a.type && BigInt(a.value) === BigInt(b.value);
    case 'double':
      return b.type === 'double' && sameDouble(a.value, b.value);
    case 'decimal128':
      // 1.0 and 1.00 are different Decimal128 values: the exponent is kept.
      return b.type === 'decimal128' && a.value === b.value;
    case 'date':
      return b.type === 'date' && BigInt(a.ms) === BigInt(b.ms);
    case 'binary':
      return (
        b.type === 'binary' &&
        a.subType.toLowerCase() === b.subType.toLowerCase() &&
        sameBytes(a.base64, b.base64)
      );
    case 'regex':
      return (
        b.type === 'regex' &&
        a.pattern === b.pattern &&
        [...a.options].sort().join('') === [...b.options].sort().join('')
      );
    case 'timestamp':
      return b.type === 'timestamp' && a.t === b.t && a.i === b.i;
    case 'code':
      return (
        b.type === 'code' &&
        a.code === b.code &&
        (a.scope === undefined
          ? b.scope === undefined
          : b.scope !== undefined && sameValue(a.scope, b.scope))
      );
    case 'dbPointer':
      return b.type === 'dbPointer' && a.ref === b.ref && sameValue(a.id, b.id);
  }
}

function diffValues(
  changes: DocumentChange[],
  path: PathSegment[],
  before: BsonValue,
  after: BsonValue,
): void {
  if (before.type === 'document' && after.type === 'document') {
    diffFields(changes, path, before.fields, after.fields);
  } else if (
    before.type === 'array' &&
    after.type === 'array' &&
    before.items.length === after.items.length
  ) {
    // Same length: change the items in place. Otherwise the array is set whole.
    after.items.forEach((item, i) =>
      diffValues(changes, [...path, i], before.items[i] as BsonValue, item),
    );
  } else if (!sameValue(before, after)) {
    changes.push({ kind: 'set', path, value: after, before });
  }
}

function diffFields(
  changes: DocumentChange[],
  path: PathSegment[],
  before: [string, BsonValue][],
  after: [string, BsonValue][],
): void {
  const kept = new Map(after);
  for (const [key, value] of before) {
    if (!kept.has(key)) changes.push({ kind: 'unset', path: [...path, key], before: value });
  }
  const previous = new Map(before);
  for (const [key, value] of after) {
    const old = previous.get(key);
    if (old === undefined) changes.push({ kind: 'set', path: [...path, key], value });
    else diffValues(changes, [...path, key], old, value);
  }
}

/**
 * What changed between the document the user started from and the one they
 * want, field by field, leaving `_id` aside (changing it is not an update).
 * Fields that only moved are not changes.
 */
export function diffDocuments(before: BsonDocument, after: BsonDocument): DocumentChange[] {
  const changes: DocumentChange[] = [];
  const withoutId = (fields: [string, BsonValue][]) => fields.filter(([key]) => key !== '_id');
  diffFields(changes, [], withoutId(before.fields), withoutId(after.fields));
  return changes;
}

/** The value of a document's `_id`, if it has one. */
export function documentId(document: BsonDocument): BsonValue | undefined {
  return document.fields.find(([key]) => key === '_id')?.[1];
}
