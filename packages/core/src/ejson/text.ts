// SPDX-License-Identifier: GPL-3.0-or-later

import { MAX_RELAXED_DATE_MS, MAX_SAFE, type EJsonMode } from './json-lines';
import type { BsonValue } from './value';

/**
 * The modes a file can be written in. `extended` is Burrowly's own lossless
 * form of the standard: as readable as it can be while every value still
 * reads back as the same type. Int32s and fractions are plain numbers,
 * recent dates are ISO text, and everything else keeps its wrapper.
 */
export type EJsonTextMode = EJsonMode | 'extended';

const quote = (text: string): string => JSON.stringify(text);
const wrapped = (key: string, value: string): string => `{"${key}":${value}}`;

function doubleText(text: string, mode: EJsonTextMode): string {
  const value = Number(text);
  const plain =
    mode === 'relaxed'
      ? Number.isFinite(value)
      : mode === 'extended' && Number.isFinite(value) && !Number.isInteger(value);
  return plain ? JSON.stringify(value) : wrapped('$numberDouble', quote(text));
}

function int64Text(text: string, mode: EJsonTextMode): string {
  const big = BigInt(text);
  // A plain number above 2^53 would be rounded by whatever reads it.
  return mode === 'relaxed' && big <= MAX_SAFE && big >= -MAX_SAFE
    ? text
    : wrapped('$numberLong', quote(text));
}

function dateText(ms: string, mode: EJsonTextMode): string {
  const value = Number(ms);
  return mode !== 'canonical' && value >= 0 && value <= MAX_RELAXED_DATE_MS
    ? wrapped('$date', quote(new Date(value).toISOString()))
    : wrapped('$date', wrapped('$numberLong', quote(ms)));
}

/**
 * A value as compact Extended JSON, keeping the order of its fields. Unlike
 * the driver's `EJSON.stringify`, relaxed text never rounds an Int64: one
 * too large for a plain number stays `$numberLong`.
 */
export function toExtendedJsonText(value: BsonValue, mode: EJsonTextMode): string {
  switch (value.type) {
    case 'document':
      return `{${value.fields
        .map(([key, field]) => `${quote(key)}:${toExtendedJsonText(field, mode)}`)
        .join(',')}}`;
    case 'array':
      return `[${value.items.map((item) => toExtendedJsonText(item, mode)).join(',')}]`;
    case 'string':
      return quote(value.value);
    case 'boolean':
      return String(value.value);
    case 'null':
      return 'null';
    case 'undefined':
      return wrapped('$undefined', 'true');
    case 'objectId':
      return wrapped('$oid', quote(value.hex));
    case 'int32':
      return mode === 'canonical' ? wrapped('$numberInt', quote(value.value)) : value.value;
    case 'int64':
      return int64Text(value.value, mode);
    case 'double':
      return doubleText(value.value, mode);
    case 'decimal128':
      return wrapped('$numberDecimal', quote(value.value));
    case 'date':
      return dateText(value.ms, mode);
    case 'binary':
      return wrapped(
        '$binary',
        `{"base64":${quote(value.base64)},"subType":${quote(value.subType)}}`,
      );
    case 'regex':
      return wrapped(
        '$regularExpression',
        `{"pattern":${quote(value.pattern)},"options":${quote(value.options)}}`,
      );
    case 'timestamp':
      return wrapped('$timestamp', `{"t":${value.t},"i":${value.i}}`);
    case 'minKey':
      return wrapped('$minKey', '1');
    case 'maxKey':
      return wrapped('$maxKey', '1');
    case 'symbol':
      return wrapped('$symbol', quote(value.value));
    case 'code':
      return value.scope
        ? `{"$code":${quote(value.code)},"$scope":${toExtendedJsonText(value.scope, mode)}}`
        : wrapped('$code', quote(value.code));
    case 'dbPointer':
      return wrapped(
        '$dbPointer',
        `{"$ref":${quote(value.ref)},"$id":${toExtendedJsonText(value.id, mode)}}`,
      );
  }
}
