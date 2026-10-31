// SPDX-License-Identifier: GPL-3.0-or-later

import { bytesToBase64 } from '../ejson/base64';
import type { BsonValue } from '../ejson/value';

/*
 * The rules for single values in query text: which BSON number type a
 * literal becomes, and how dates, decimals, binary data and regex flags are
 * read. Everything is computed from the literal's text, never evaluated.
 */

const INT32_MIN = -(2n ** 31n);
const INT32_MAX = 2n ** 31n - 1n;
const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
const UINT32_MAX = 2 ** 32 - 1;

/** JavaScript dates cover ±100,000,000 days around the epoch. */
const MAX_DATE_MS = 8.64e15;

/** A double as canonical Extended JSON writes it: "1.0", "-0.0", "1.5e+300", "NaN". */
export function doubleText(value: number): string {
  if (Number.isNaN(value)) return 'NaN';
  if (value === Infinity) return 'Infinity';
  if (value === -Infinity) return '-Infinity';
  if (Object.is(value, -0)) return '-0.0';
  return Number.isInteger(value) ? value.toFixed(1) : String(value);
}

/**
 * An integer literal (decimal digits or 0x hex, with an optional sign) as
 * the smallest type that holds it exactly: Int32, then Int64, else Double.
 * `-0` stays a negative-zero Double, as in JavaScript.
 */
export function integerValue(text: string): BsonValue {
  const negative = text.startsWith('-');
  const digits = text.replace(/^[+-]/, '');
  const magnitude = BigInt(digits);
  if (negative && magnitude === 0n) return { type: 'double', value: '-0.0' };
  const value = negative ? -magnitude : magnitude;
  if (value >= INT32_MIN && value <= INT32_MAX) return { type: 'int32', value: String(value) };
  if (value >= INT64_MIN && value <= INT64_MAX) return { type: 'int64', value: String(value) };
  return { type: 'double', value: doubleText(Number(value)) };
}

/** An integer that fits the given range, from a number value or a string of digits. */
export function integerIn(
  value: BsonValue,
  range: 'int32' | 'int64' | 'uint32',
): bigint | undefined {
  let integer: bigint | undefined;
  if (value.type === 'int32' || value.type === 'int64') integer = BigInt(value.value);
  else if (value.type === 'double') {
    const number = Number(value.value);
    if (Number.isSafeInteger(number)) integer = BigInt(number);
  } else if (value.type === 'string' && /^\s*[+-]?\d+\s*$/.test(value.value)) {
    integer = BigInt(value.value.trim());
  }
  if (integer === undefined) return undefined;
  const [min, max] =
    range === 'int32'
      ? [INT32_MIN, INT32_MAX]
      : range === 'int64'
        ? [INT64_MIN, INT64_MAX]
        : [0n, BigInt(UINT32_MAX)];
  return integer >= min && integer <= max ? integer : undefined;
}

/** The numeric value of a number, or of a string that spells one; undefined otherwise. */
export function numberOf(value: BsonValue): number | undefined {
  switch (value.type) {
    case 'int32':
    case 'int64':
    case 'double':
      return Number(value.value);
    case 'string': {
      const text = value.value.trim();
      if (/^[+-]?(Infinity|NaN)$/.test(text)) return Number(text);
      return DECIMAL_NUMBER.test(text) ? Number(text) : undefined;
    }
    default:
      return undefined;
  }
}

const DECIMAL_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const DECIMAL_SPECIAL = /^[+-]?(?:Inf|Infinity|NaN)$/i;
/** Decimal128 holds 34 significant digits. */
const DECIMAL_DIGITS = 34;

/**
 * Whether text is a Decimal128 value that can be stored exactly: a decimal
 * number with at most 34 significant digits, or Infinity or NaN. (The
 * exponent range is checked when the value is built in the main process.)
 */
export function isDecimalText(text: string): boolean {
  if (DECIMAL_SPECIAL.test(text)) return true;
  if (!DECIMAL_NUMBER.test(text)) return false;
  const mantissa = text.replace(/^[+-]/, '').replace(/[eE].*$/, '');
  const significant = mantissa.replace('.', '').replace(/^0+/, '').replace(/0+$/, '');
  return significant.length <= DECIMAL_DIGITS;
}

const ISO_DATE =
  /^([+-]\d{6}|\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?)?\s*(?:([Zz])|([+-])(\d{2}):?(\d{2}))?$/;

/**
 * Milliseconds since the epoch for an ISO-8601 date such as `2024-05-01`,
 * `2024-05-01T10:30:00Z` or `2024-05-01 10:30:00.250+05:30`.
 *
 * A date and time without a time zone is UTC, as `ISODate` reads it in the
 * MongoDB shell, unless `localTime` asks for JavaScript's `new Date` rule
 * (local time). A date alone is always UTC. Undefined when invalid.
 */
export function parseIsoDate(text: string, { localTime = false } = {}): number | undefined {
  const match = ISO_DATE.exec(text.trim());
  if (!match) return undefined;
  const [, y, mo, d, h, mi, s, fraction, zulu, sign, oh, om] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hours = Number(h ?? 0);
  const minutes = Number(mi ?? 0);
  const seconds = Number(s ?? 0);
  const ms = Number((fraction ?? '').padEnd(3, '0').slice(0, 3));
  if (month < 1 || month > 12 || day < 1 || hours > 23 || minutes > 59 || seconds > 59) {
    return undefined;
  }
  const date = new Date(0);
  const local = localTime && h !== undefined && !zulu && !sign;
  // setFullYear, unlike Date.UTC, does not read years 0–99 as 1900–1999.
  if (local) {
    date.setFullYear(year, month - 1, day);
    date.setHours(hours, minutes, seconds, ms);
  } else {
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(hours, minutes, seconds, ms);
  }
  // Day 31 of a 30-day month rolls over; refuse it instead.
  const dayOfMonth = local ? date.getDate() : date.getUTCDate();
  if (dayOfMonth !== day) return undefined;
  let time = date.getTime();
  if (sign) {
    const offsetHours = Number(oh);
    const offsetMinutes = Number(om);
    if (offsetHours > 23 || offsetMinutes > 59) return undefined;
    const offset = (offsetHours * 60 + offsetMinutes) * 60_000;
    time += sign === '+' ? -offset : offset;
  }
  return Number.isFinite(time) && Math.abs(time) <= MAX_DATE_MS ? time : undefined;
}

/** A date value from milliseconds; undefined outside JavaScript's date range. */
export function dateFromMs(ms: number): BsonValue | undefined {
  if (!Number.isFinite(ms) || Math.abs(ms) > MAX_DATE_MS) return undefined;
  return { type: 'date', ms: String(Math.trunc(ms)) };
}

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function isBase64(text: string): boolean {
  return BASE64.test(text);
}

/** Binary data from hex digits; undefined when the text is not whole bytes of hex. */
export function hexToBase64(hex: string): string | undefined {
  if (!/^(?:[0-9a-fA-F]{2})*$/.test(hex)) return undefined;
  const bytes = Array.from({ length: hex.length / 2 }, (_, i) =>
    parseInt(hex.slice(i * 2, i * 2 + 2), 16),
  );
  return bytesToBase64(bytes);
}

/** A UUID (with or without dashes) as subtype 4 binary data. */
export function uuidValue(text: string): BsonValue | undefined {
  const hex = text.trim();
  const bare = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(
    hex,
  )
    ? hex.replace(/-/g, '')
    : hex;
  if (!/^[0-9a-fA-F]{32}$/.test(bare)) return undefined;
  const base64 = hexToBase64(bare);
  return base64 === undefined ? undefined : { type: 'binary', base64, subType: '04' };
}

export function isObjectIdHex(text: string): boolean {
  return /^[0-9a-fA-F]{24}$/.test(text);
}

/** Options a BSON regular expression may carry. */
const BSON_REGEX_OPTIONS = new Set(['i', 'l', 'm', 's', 'u', 'x']);

/**
 * Regex flags as BSON stores them (sorted), or undefined when a flag has no
 * BSON meaning (JavaScript's `g`, `y`, `d`, `v`) or repeats.
 */
export function regexOptions(flags: string): string | undefined {
  const letters = [...flags];
  if (new Set(letters).size !== letters.length) return undefined;
  if (!letters.every((flag) => BSON_REGEX_OPTIONS.has(flag))) return undefined;
  return letters.sort().join('');
}
