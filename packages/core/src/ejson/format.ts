// SPDX-License-Identifier: GPL-3.0-or-later

import { base64ToBytes } from './base64';
import type { BsonValue } from './value';

/** JavaScript dates cover ±100,000,000 days around the epoch; BSON dates reach further. */
const MAX_DATE_MS = 8.64e15;

/** An ISO-8601 date in UTC, or the raw milliseconds when JavaScript cannot represent it. */
export function dateText(ms: string): string {
  const value = Number(ms);
  return Math.abs(value) <= MAX_DATE_MS ? new Date(value).toISOString() : `${ms} ms`;
}

function base64ToHex(base64: string): string {
  return base64ToBytes(base64)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** A subtype 4 binary as a UUID string; undefined when it is not 16 bytes. */
export function uuidText(base64: string): string | undefined {
  const hex = base64ToHex(base64);
  if (hex.length !== 32) return undefined;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The number of bytes a base64 string encodes. */
export function base64Length(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return (base64.length / 4) * 3 - padding;
}

const quote = (text: string): string => JSON.stringify(text);

/**
 * A one-line text for a scalar value, as shown in tree and table cells.
 * Numbers, strings and dates show plainly (the type is shown next to them);
 * other types use the familiar shell notation, e.g. `ObjectId("…")`.
 * Documents and arrays have no leaf text: callers summarise them.
 */
export function leafText(value: BsonValue): string {
  switch (value.type) {
    case 'string':
      return value.value;
    case 'boolean':
      return String(value.value);
    case 'null':
    case 'undefined':
    case 'minKey':
    case 'maxKey':
      return { null: 'null', undefined: 'undefined', minKey: 'MinKey()', maxKey: 'MaxKey()' }[
        value.type
      ];
    case 'int32':
    case 'int64':
    case 'double':
    case 'decimal128':
      return value.value;
    case 'objectId':
      return `ObjectId(${quote(value.hex)})`;
    case 'date':
      return dateText(value.ms);
    case 'binary': {
      const uuid = value.subType === '04' ? uuidText(value.base64) : undefined;
      return uuid
        ? `UUID(${quote(uuid)})`
        : `BinData(${parseInt(value.subType, 16)}, ${quote(value.base64)})`;
    }
    case 'regex':
      return `/${value.pattern}/${value.options}`;
    case 'timestamp':
      return `Timestamp({ t: ${value.t}, i: ${value.i} })`;
    case 'code':
      return value.scope ? `Code(${quote(value.code)}, …)` : `Code(${quote(value.code)})`;
    case 'symbol':
      return `Symbol(${quote(value.value)})`;
    case 'dbPointer':
      return `DBPointer(${quote(value.ref)}, ${leafText(value.id)})`;
    case 'document':
    case 'array':
      return '';
  }
}
