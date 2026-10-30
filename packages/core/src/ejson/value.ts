// SPDX-License-Identifier: GPL-3.0-or-later

import { bytesToBase64 } from './base64';

/**
 * A BSON value as read from canonical Extended JSON, without the `bson`
 * package. Numbers keep their exact text, so nothing is lost to JavaScript
 * floating point: an Int64 above 2^53 or a Decimal128 shows as stored.
 */
export type BsonValue =
  | { type: 'document'; fields: [string, BsonValue][] }
  | { type: 'array'; items: BsonValue[] }
  | { type: 'string'; value: string }
  | { type: 'boolean'; value: boolean }
  | { type: 'null' }
  | { type: 'undefined' }
  | { type: 'objectId'; hex: string }
  | { type: 'int32'; value: string }
  | { type: 'int64'; value: string }
  /** Canonical text: "1.0", "-0.0", "1.5e+300", "NaN", "Infinity" or "-Infinity". */
  | { type: 'double'; value: string }
  | { type: 'decimal128'; value: string }
  /** Milliseconds since the epoch, as Int64 text (dates may lie outside JavaScript's range). */
  | { type: 'date'; ms: string }
  /** Subtype as two hex digits ("04" is a UUID). */
  | { type: 'binary'; base64: string; subType: string }
  | { type: 'regex'; pattern: string; options: string }
  | { type: 'timestamp'; t: number; i: number }
  | { type: 'minKey' }
  | { type: 'maxKey' }
  | { type: 'code'; code: string; scope?: BsonValue }
  | { type: 'symbol'; value: string }
  | { type: 'dbPointer'; ref: string; id: BsonValue };

export type BsonType = BsonValue['type'];
export type BsonDocument = Extract<BsonValue, { type: 'document' }>;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

function isObject(value: Json): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactly(object: JsonObject, ...keys: string[]): boolean {
  const own = Object.keys(object);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(object, key));
}

const str = (value: Json | undefined): value is string => typeof value === 'string';

/** Recognises one of the `$`-wrappers of the Extended JSON spec; undefined for ordinary objects. */
function wrapper(object: JsonObject): BsonValue | undefined {
  const keys = Object.keys(object);
  const first = keys[0];
  if (first === undefined || !first.startsWith('$')) return undefined;
  const value = object[first];

  if (keys.length === 1) {
    switch (first) {
      case '$oid':
        return str(value) ? { type: 'objectId', hex: value } : undefined;
      case '$numberInt':
        return str(value) ? { type: 'int32', value } : undefined;
      case '$numberLong':
        return str(value) ? { type: 'int64', value } : undefined;
      case '$numberDouble':
        return str(value) ? { type: 'double', value } : undefined;
      case '$numberDecimal':
        return str(value) ? { type: 'decimal128', value } : undefined;
      case '$symbol':
        return str(value) ? { type: 'symbol', value } : undefined;
      case '$code':
        return str(value) ? { type: 'code', code: value } : undefined;
      case '$minKey':
        return value === 1 ? { type: 'minKey' } : undefined;
      case '$maxKey':
        return value === 1 ? { type: 'maxKey' } : undefined;
      case '$undefined':
        return value === true ? { type: 'undefined' } : undefined;
      case '$date':
        if (value !== undefined && isObject(value) && hasExactly(value, '$numberLong')) {
          const ms = value['$numberLong'];
          return str(ms) ? { type: 'date', ms } : undefined;
        }
        // Relaxed form: an ISO-8601 string.
        if (str(value)) {
          const ms = Date.parse(value);
          return Number.isNaN(ms) ? undefined : { type: 'date', ms: String(ms) };
        }
        return undefined;
      case '$binary':
        if (value !== undefined && isObject(value) && hasExactly(value, 'base64', 'subType')) {
          const { base64, subType } = value;
          return str(base64) && str(subType)
            ? { type: 'binary', base64, subType: subType.padStart(2, '0') }
            : undefined;
        }
        return undefined;
      case '$uuid':
        return str(value) ? uuidToBinary(value) : undefined;
      case '$regularExpression':
        if (value !== undefined && isObject(value) && hasExactly(value, 'pattern', 'options')) {
          const { pattern, options } = value;
          return str(pattern) && str(options) ? { type: 'regex', pattern, options } : undefined;
        }
        return undefined;
      case '$timestamp':
        if (value !== undefined && isObject(value) && hasExactly(value, 't', 'i')) {
          const { t, i } = value;
          return typeof t === 'number' && typeof i === 'number'
            ? { type: 'timestamp', t, i }
            : undefined;
        }
        return undefined;
      case '$dbPointer':
        if (value !== undefined && isObject(value) && hasExactly(value, '$ref', '$id')) {
          const { $ref: ref, $id: id } = value;
          return str(ref) && id !== undefined
            ? { type: 'dbPointer', ref, id: classify(id) }
            : undefined;
        }
        return undefined;
    }
  }
  if (hasExactly(object, '$code', '$scope') && str(object['$code'])) {
    const scope = object['$scope'];
    if (scope !== undefined && isObject(scope)) {
      return { type: 'code', code: object['$code'], scope: classify(scope) };
    }
  }
  // Legacy binary form: { "$binary": "<base64>", "$type": "<hex>" }.
  if (hasExactly(object, '$binary', '$type') && str(object['$binary']) && str(object['$type'])) {
    return { type: 'binary', base64: object['$binary'], subType: object['$type'].padStart(2, '0') };
  }
  return undefined;
}

function uuidToBinary(uuid: string): BsonValue | undefined {
  const hex = uuid.replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/i.test(hex)) return undefined;
  const bytes = Array.from({ length: 16 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
  return { type: 'binary', base64: bytesToBase64(bytes), subType: '04' };
}

function classify(json: Json): BsonValue {
  if (json === null) return { type: 'null' };
  if (typeof json === 'boolean') return { type: 'boolean', value: json };
  if (typeof json === 'string') return { type: 'string', value: json };
  // Canonical EJSON wraps every number; plain ones come from relaxed input.
  if (typeof json === 'number') {
    return Number.isInteger(json) && Math.abs(json) <= 0x7fffffff
      ? { type: 'int32', value: String(json) }
      : { type: 'double', value: String(json) };
  }
  if (Array.isArray(json)) return { type: 'array', items: json.map(classify) };
  return (
    wrapper(json) ?? {
      type: 'document',
      fields: Object.entries(json).map(([key, value]) => [key, classify(value)]),
    }
  );
}

/** Parses one document sent by the main process as canonical Extended JSON. */
export function parseCanonical(text: string): BsonValue {
  return classify(JSON.parse(text) as Json);
}

/** The value at a top-level field of a document, if present. */
export function fieldOf(document: BsonValue, name: string): BsonValue | undefined {
  if (document.type !== 'document') return undefined;
  return document.fields.find(([key]) => key === name)?.[1];
}
