// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonValue } from '../ejson/value';
import type { QueryErrorCode } from './errors';
import {
  dateFromMs,
  doubleText,
  integerIn,
  isBase64,
  isDecimalText,
  isObjectIdHex,
  parseIsoDate,
  regexOptions,
  uuidValue,
} from './scalars';

type Fields = [string, BsonValue][];

/** Keys that start an Extended JSON wrapper. None of them is a query operator. */
const WRAPPER_KEYS = new Set([
  '$oid',
  '$numberInt',
  '$numberLong',
  '$numberDouble',
  '$numberDecimal',
  '$symbol',
  '$code',
  '$minKey',
  '$maxKey',
  '$undefined',
  '$date',
  '$binary',
  '$uuid',
  '$regularExpression',
  '$timestamp',
  '$dbPointer',
]);

const text = (value: BsonValue | undefined): string | undefined =>
  value?.type === 'string' ? value.value : undefined;

function only(fields: Fields, ...keys: string[]): boolean {
  return fields.length === keys.length && keys.every((key) => fields.some(([k]) => k === key));
}

function get(fields: Fields, key: string): BsonValue | undefined {
  return fields.find(([k]) => k === key)?.[1];
}

/**
 * Reads a document written as an Extended JSON wrapper (canonical or relaxed,
 * e.g. `{"$oid": "…"}` or `{"$date": "2024-01-01T00:00:00Z"}`). Returns
 * undefined for ordinary documents, the value for a wrapper, and an error code
 * for a wrapper key with the wrong shape: such a key has no other meaning.
 */
export function fromWrapper(
  fields: Fields,
  allowUndefined = false,
): BsonValue | QueryErrorCode | undefined {
  const [first] = fields;
  if (!first || !WRAPPER_KEYS.has(first[0])) return undefined;
  const [key, value] = first;

  // The two wrappers with two keys.
  if (key === '$code' && only(fields, '$code', '$scope')) {
    const code = text(get(fields, '$code'));
    const scope = get(fields, '$scope');
    return code !== undefined && scope?.type === 'document'
      ? { type: 'code', code, scope }
      : 'invalidExtendedJson';
  }
  if (key === '$binary' && only(fields, '$binary', '$type')) {
    const base64 = text(get(fields, '$binary'));
    const subType = text(get(fields, '$type'));
    return base64 !== undefined && subType !== undefined
      ? binary(base64, subType)
      : 'invalidExtendedJson';
  }
  if (fields.length !== 1) return 'invalidExtendedJson';

  const string = text(value);
  switch (key) {
    case '$oid':
      return string !== undefined && isObjectIdHex(string)
        ? { type: 'objectId', hex: string.toLowerCase() }
        : 'invalidObjectId';
    case '$numberInt': {
      const integer = string === undefined ? undefined : integerIn(value, 'int32');
      return integer === undefined ? 'invalidNumber' : { type: 'int32', value: String(integer) };
    }
    case '$numberLong': {
      const integer = string === undefined ? undefined : integerIn(value, 'int64');
      return integer === undefined ? 'invalidNumber' : { type: 'int64', value: String(integer) };
    }
    case '$numberDouble': {
      const number = string === undefined ? undefined : doubleFromText(string);
      return number === undefined ? 'invalidNumber' : { type: 'double', value: doubleText(number) };
    }
    case '$numberDecimal':
      return string !== undefined && isDecimalText(string)
        ? { type: 'decimal128', value: string }
        : 'invalidDecimal';
    case '$symbol':
      return string === undefined ? 'invalidExtendedJson' : { type: 'symbol', value: string };
    case '$code':
      return string === undefined ? 'invalidExtendedJson' : { type: 'code', code: string };
    case '$minKey':
    case '$maxKey':
      return integerIn(value, 'int32') === 1n && value.type !== 'string'
        ? { type: key === '$minKey' ? 'minKey' : 'maxKey' }
        : 'invalidExtendedJson';
    case '$undefined':
      if (!allowUndefined) return 'undefinedNotSupported';
      return value.type === 'boolean' && value.value
        ? { type: 'undefined' }
        : 'invalidExtendedJson';
    case '$date':
      return date(value);
    case '$binary': {
      if (value.type !== 'document' || !only(value.fields, 'base64', 'subType')) {
        return 'invalidBinary';
      }
      const base64 = text(get(value.fields, 'base64'));
      const subType = text(get(value.fields, 'subType'));
      return base64 !== undefined && subType !== undefined
        ? binary(base64, subType)
        : 'invalidBinary';
    }
    case '$uuid':
      return (string === undefined ? undefined : uuidValue(string)) ?? 'invalidUuid';
    case '$regularExpression': {
      if (value.type !== 'document' || !only(value.fields, 'pattern', 'options')) {
        return 'invalidExtendedJson';
      }
      const pattern = text(get(value.fields, 'pattern'));
      const flags = text(get(value.fields, 'options'));
      const options = flags === undefined ? undefined : regexOptions(flags);
      if (pattern === undefined || flags === undefined) return 'invalidExtendedJson';
      return options === undefined ? 'invalidRegexFlags' : { type: 'regex', pattern, options };
    }
    case '$timestamp': {
      if (value.type !== 'document' || !only(value.fields, 't', 'i')) return 'invalidTimestamp';
      return timestamp(get(value.fields, 't'), get(value.fields, 'i'));
    }
    case '$dbPointer': {
      if (value.type !== 'document' || !only(value.fields, '$ref', '$id')) {
        return 'invalidExtendedJson';
      }
      const ref = text(get(value.fields, '$ref'));
      const id = get(value.fields, '$id');
      return ref !== undefined && id?.type === 'objectId'
        ? { type: 'dbPointer', ref, id }
        : 'invalidExtendedJson';
    }
  }
  return undefined;
}

function doubleFromText(string: string): number | undefined {
  if (/^-?(Infinity|NaN)$/.test(string)) return Number(string);
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(string)
    ? Number(string)
    : undefined;
}

function date(value: BsonValue): BsonValue | QueryErrorCode {
  // Canonical: { "$numberLong": "<ms>" }, already read as an Int64 wrapper.
  if (value.type === 'int64' || value.type === 'int32') {
    return { type: 'date', ms: value.value };
  }
  // Relaxed: an ISO-8601 string. Legacy: a plain number of milliseconds.
  if (value.type === 'string') {
    const ms = parseIsoDate(value.value);
    return (ms === undefined ? undefined : dateFromMs(ms)) ?? 'invalidDate';
  }
  if (value.type === 'double') return dateFromMs(Number(value.value)) ?? 'invalidDate';
  return 'invalidDate';
}

export function binary(base64: string, subType: string): BsonValue | QueryErrorCode {
  if (!isBase64(base64) || !/^[0-9a-fA-F]{1,2}$/.test(subType)) return 'invalidBinary';
  return { type: 'binary', base64, subType: subType.toLowerCase().padStart(2, '0') };
}

export function timestamp(
  t: BsonValue | undefined,
  i: BsonValue | undefined,
): BsonValue | QueryErrorCode {
  const seconds = t && t.type !== 'string' ? integerIn(t, 'uint32') : undefined;
  const increment = i && i.type !== 'string' ? integerIn(i, 'uint32') : undefined;
  return seconds === undefined || increment === undefined
    ? 'invalidTimestamp'
    : { type: 'timestamp', t: Number(seconds), i: Number(increment) };
}
