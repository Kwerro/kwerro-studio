// SPDX-License-Identifier: GPL-3.0-or-later

import {
  Binary,
  BSONRegExp,
  BSONSymbol,
  Code,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  ObjectId,
  Timestamp,
  type Document,
} from 'mongodb';
import type { BsonDocument, BsonValue } from '@burrowly/core';

/** A parsed value the driver cannot represent, e.g. a Decimal128 exponent out of range. */
export class QueryValueError extends Error {
  constructor(readonly valueType: BsonValue['type']) {
    super(`Cannot build a ${valueType} value`);
    this.name = 'QueryValueError';
  }
}

/** Keys JavaScript objects list before all others, whatever order they were added in. */
const ARRAY_INDEX = /^(?:0|[1-9]\d{0,9})$/;
export const isIndexLike = (key: string): boolean =>
  ARRAY_INDEX.test(key) && Number(key) < 2 ** 32 - 1;

/** Sets an own property, even for keys such as `__proto__`. */
export function define(target: Document, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * The driver value for a parsed query value. BSON types map to the `bson`
 * classes the driver serializes exactly (Int32, Long, Double, Decimal128 …).
 *
 * Nested documents with integer-like keys become a `Map`, because a plain
 * object would move those keys first and change an exact-match filter such as
 * `{ size: { "2": 1, w: 3 } }`. Throws `QueryValueError` for values the
 * driver refuses.
 */
export function toDriverValue(value: BsonValue): unknown {
  try {
    return convert(value);
  } catch (error: unknown) {
    if (error instanceof QueryValueError) throw error;
    throw new QueryValueError(value.type);
  }
}

/**
 * The driver document for a parsed filter, projection or sort. The top level
 * is always a plain object: the order of its keys does not change what a
 * filter or projection means.
 */
export function toDriverDocument(document: BsonDocument): Document {
  const out: Document = {};
  for (const [key, value] of document.fields) define(out, key, toDriverValue(value));
  return out;
}

function convert(value: BsonValue): unknown {
  switch (value.type) {
    case 'document': {
      if (value.fields.some(([key]) => isIndexLike(key))) {
        return new Map(value.fields.map(([key, field]) => [key, convert(field)]));
      }
      const out: Document = {};
      for (const [key, field] of value.fields) define(out, key, convert(field));
      return out;
    }
    case 'array':
      return value.items.map(convert);
    case 'string':
      return value.value;
    case 'boolean':
      return value.value;
    case 'null':
      return null;
    case 'objectId':
      return ObjectId.createFromHexString(value.hex);
    case 'int32':
      return new Int32(Number(value.value));
    case 'int64':
      return Long.fromString(value.value);
    case 'double':
      return new Double(Number(value.value));
    case 'decimal128':
      return Decimal128.fromString(value.value);
    case 'date': {
      const date = new Date(Number(value.ms));
      if (Number.isNaN(date.getTime())) throw new QueryValueError('date');
      return date;
    }
    case 'binary':
      return new Binary(Buffer.from(value.base64, 'base64'), parseInt(value.subType, 16));
    case 'regex':
      return new BSONRegExp(value.pattern, value.options);
    case 'timestamp':
      return new Timestamp({ t: value.t, i: value.i });
    case 'minKey':
      return new MinKey();
    case 'maxKey':
      return new MaxKey();
    case 'code':
      return new Code(value.code, value.scope ? (convert(value.scope) as Document) : undefined);
    case 'symbol':
      return new BSONSymbol(value.value);
    case 'dbPointer':
      // bson cannot write this deprecated type: it would send a DBRef document instead.
      throw new QueryValueError('dbPointer');
    case 'undefined':
      // The parser refuses `undefined`; the driver would silently send null.
      throw new QueryValueError('undefined');
  }
}
