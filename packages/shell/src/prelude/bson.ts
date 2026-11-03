// SPDX-License-Identifier: GPL-3.0-or-later

import { base64ToBytes, bytesToBase64, bytesToHex, hexToBytes } from './base64';

/*
 * BSON values in the shell. Each class keeps its value exactly (an Int64 as a
 * bigint, a Decimal128 as its text, binary data as bytes) and knows two
 * things about itself:
 * - `[SHOW](show)`: how the output shows it, written so it can be typed back in
 *   (`ObjectId("…")`, `NumberLong("…")`)
 * - `[CANONICAL]()`: its canonical Extended JSON wrapper, whose nested values
 *   the writer in ejson.ts converts in turn
 *
 * The shell's globals (`ObjectId`, `NumberLong`, `UUID`, …) are these classes,
 * callable with or without `new`.
 */

export const SHOW = Symbol('show');
export const CANONICAL = Symbol('canonical');

/** Marks a value inside a wrapper that the Extended JSON writer converts in turn. */
export class Nested {
  constructor(readonly value: unknown) {}
}

/** Shows a nested value (a DBRef's id, a Code's scope) the way the output does. */
export type ShowNested = (value: unknown) => string;

export interface BsonClassValue {
  [SHOW](show: ShowNested): string;
  [CANONICAL](): Record<string, unknown>;
}

const INT32_MIN = -(2 ** 31);
const INT32_MAX = 2 ** 31 - 1;
const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
const UINT32_MAX = 2 ** 32 - 1;
/** The range of a JavaScript Date, in milliseconds either side of the epoch. */
const DATE_RANGE_MS = 8.64e15;
const INTEGER = /^[+-]?\d+$/;
const DECIMAL = /^[+-]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|inf(?:inity)?|nan)$/i;
const OBJECT_ID = /^[0-9a-fA-F]{24}$/;
const UUID_TEXT =
  /^[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}$/;
const REGEX_OPTIONS = 'ilmsux';

const quote = (text: string): string => JSON.stringify(text);

/** Random bytes as hex, from the host; set when the prelude is installed. */
let randomHex: (count: number) => string = () => {
  throw new Error('No source of random bytes.');
};

export function setRandomSource(source: (count: number) => string): void {
  randomHex = source;
}

function randomBytes(count: number): Uint8Array {
  const bytes = hexToBytes(randomHex(count));
  if (bytes?.length !== count) throw new Error('The source of random bytes failed.');
  return bytes;
}

// ObjectId -------------------------------------------------------------------

let processUnique: Uint8Array | undefined;
let counter: number | undefined;

export class ObjectIdValue implements BsonClassValue {
  readonly #hex: string;

  constructor(input?: string | ObjectIdValue) {
    if (input === undefined) {
      this.#hex = generateObjectId(Math.floor(Date.now() / 1000));
    } else if (input instanceof ObjectIdValue) {
      this.#hex = input.#hex;
    } else if (typeof input === 'string' && OBJECT_ID.test(input)) {
      this.#hex = input.toLowerCase();
    } else {
      throw new TypeError('ObjectId() takes a 24-digit hex string, or nothing for a new id.');
    }
  }

  /** An id whose timestamp is `seconds` and whose other bytes are zero, for range queries. */
  static createFromTime(seconds: number): ObjectIdValue {
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > UINT32_MAX) {
      throw new RangeError('ObjectId.createFromTime() takes whole seconds since 1970.');
    }
    return new ObjectIdValue(seconds.toString(16).padStart(8, '0') + '0'.repeat(16));
  }

  static isValid(value: unknown): boolean {
    return value instanceof ObjectIdValue || (typeof value === 'string' && OBJECT_ID.test(value));
  }

  get str(): string {
    return this.#hex;
  }

  toHexString(): string {
    return this.#hex;
  }

  toString(): string {
    return this.#hex;
  }

  toJSON(): string {
    return this.#hex;
  }

  getTimestamp(): Date {
    return new Date(Number.parseInt(this.#hex.slice(0, 8), 16) * 1000);
  }

  equals(other: unknown): boolean {
    if (other instanceof ObjectIdValue) return other.#hex === this.#hex;
    return typeof other === 'string' && other.toLowerCase() === this.#hex;
  }

  [SHOW](): string {
    return `ObjectId(${quote(this.#hex)})`;
  }

  [CANONICAL](): Record<string, unknown> {
    return { $oid: this.#hex };
  }
}

/** Four bytes of seconds, five random bytes for this shell, three of a counter. */
function generateObjectId(seconds: number): string {
  processUnique ??= randomBytes(5);
  if (counter === undefined) {
    const start = randomBytes(3);
    counter = ((start[0] ?? 0) << 16) | ((start[1] ?? 0) << 8) | (start[2] ?? 0);
  }
  counter = (counter + 1) % 0x1000000;
  return (
    (seconds >>> 0).toString(16).padStart(8, '0') +
    bytesToHex(processUnique) +
    counter.toString(16).padStart(6, '0')
  );
}

// Numbers --------------------------------------------------------------------

export class Int32Value implements BsonClassValue {
  readonly value: number;

  constructor(input: number | string = 0) {
    const value = typeof input === 'string' && INTEGER.test(input.trim()) ? Number(input) : input;
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < INT32_MIN ||
      value > INT32_MAX
    ) {
      throw new RangeError('NumberInt() takes a whole number between -2147483648 and 2147483647.');
    }
    this.value = value;
  }

  valueOf(): number {
    return this.value;
  }

  toString(): string {
    return String(this.value);
  }

  toJSON(): number {
    return this.value;
  }

  [SHOW](): string {
    return `NumberInt(${this.value})`;
  }

  [CANONICAL](): Record<string, unknown> {
    return { $numberInt: String(this.value) };
  }
}

export class LongValue implements BsonClassValue {
  readonly #value: bigint;

  constructor(input: number | string | bigint = 0) {
    this.#value = toInt64(input);
  }

  toBigInt(): bigint {
    return this.#value;
  }

  /** As a JavaScript number, which is exact only between ±2^53. */
  toNumber(): number {
    return Number(this.#value);
  }

  valueOf(): number {
    return Number(this.#value);
  }

  toString(): string {
    return this.#value.toString();
  }

  toJSON(): string {
    return this.#value.toString();
  }

  [SHOW](): string {
    return `NumberLong(${quote(this.#value.toString())})`;
  }

  [CANONICAL](): Record<string, unknown> {
    return { $numberLong: this.#value.toString() };
  }
}

function toInt64(input: unknown): bigint {
  let value: bigint | undefined;
  if (typeof input === 'bigint') value = input;
  else if (typeof input === 'string' && INTEGER.test(input.trim())) value = BigInt(input.trim());
  else if (typeof input === 'number' && Number.isSafeInteger(input)) value = BigInt(input);
  else if (typeof input === 'number' && Number.isInteger(input)) {
    throw new RangeError(
      'NumberLong() of a number beyond ±2^53 loses digits: pass it as a string.',
    );
  }
  if (value === undefined || value < INT64_MIN || value > INT64_MAX) {
    throw new RangeError('NumberLong() takes a whole number within the 64-bit range.');
  }
  return value;
}

/** A double written explicitly, so a whole number is stored as a double, not an Int32. */
export class DoubleValue implements BsonClassValue {
  readonly value: number;

  constructor(input: number | string = 0) {
    const value = typeof input === 'string' ? Number(input) : input;
    if (
      typeof value !== 'number' ||
      (typeof input === 'string' && Number.isNaN(value) && input.trim() !== 'NaN')
    ) {
      throw new TypeError('Double() takes a number.');
    }
    this.value = value;
  }

  valueOf(): number {
    return this.value;
  }

  toString(): string {
    return String(this.value);
  }

  toJSON(): number {
    return this.value;
  }

  [SHOW](): string {
    return `Double(${doubleText(this.value)})`;
  }

  [CANONICAL](): Record<string, unknown> {
    return { $numberDouble: doubleText(this.value) };
  }
}

/** A double's canonical text: "1.0", "-0.0", "1.5", "1e+21", "NaN", "Infinity". */
export function doubleText(value: number): string {
  if (Object.is(value, -0)) return '-0.0';
  if (Number.isInteger(value) && Math.abs(value) < 1e21) return `${value}.0`;
  return String(value);
}

export class Decimal128Value implements BsonClassValue {
  readonly #text: string;

  constructor(input: string | number = '0') {
    const text = typeof input === 'number' && Number.isFinite(input) ? String(input) : input;
    if (typeof text !== 'string' || !DECIMAL.test(text.trim())) {
      throw new TypeError('NumberDecimal() takes a decimal number as a string, such as "1.10".');
    }
    this.#text = text.trim();
  }

  toString(): string {
    return this.#text;
  }

  toJSON(): string {
    return this.#text;
  }

  [SHOW](): string {
    return `NumberDecimal(${quote(this.#text)})`;
  }

  [CANONICAL](): Record<string, unknown> {
    return { $numberDecimal: this.#text };
  }
}

// Binary ---------------------------------------------------------------------

const SUBTYPE_UUID = 4;
const SUBTYPE_MD5 = 5;

export class BinaryValue implements BsonClassValue {
  readonly #bytes: Uint8Array;
  readonly #subtype: number;

  constructor(subtype: number, base64: string) {
    if (!Number.isInteger(subtype) || subtype < 0 || subtype > 255) {
      throw new RangeError('BinData() takes a subtype from 0 to 255.');
    }
    const bytes = typeof base64 === 'string' ? base64ToBytes(base64) : undefined;
    if (!bytes) throw new TypeError('BinData() takes base64 text, such as "AQI=".');
    this.#bytes = bytes;
    this.#subtype = subtype;
  }

  static fromBytes(subtype: number, bytes: Uint8Array): BinaryValue {
    return new BinaryValue(subtype, bytesToBase64(bytes));
  }

  subtype(): number {
    return this.#subtype;
  }

  length(): number {
    return this.#bytes.length;
  }

  base64(): string {
    return bytesToBase64(this.#bytes);
  }

  hex(): string {
    return bytesToHex(this.#bytes);
  }

  toString(): string {
    return this.isUuid() ? uuidText(this.hex()) : this.base64();
  }

  toJSON(): string {
    return this.toString();
  }

  private isUuid(): boolean {
    return this.#subtype === SUBTYPE_UUID && this.#bytes.length === 16;
  }

  [SHOW](): string {
    if (this.isUuid()) return `UUID(${quote(uuidText(this.hex()))})`;
    return `BinData(${this.#subtype}, ${quote(this.base64())})`;
  }

  [CANONICAL](): Record<string, unknown> {
    return {
      $binary: { base64: this.base64(), subType: this.#subtype.toString(16).padStart(2, '0') },
    };
  }
}

function uuidText(hex: string): string {
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

/** `UUID()`: a new random (version 4) UUID; `UUID("…")`: one from its hex, dashes optional. */
export function makeUuid(text?: string): BinaryValue {
  if (text === undefined) {
    const bytes = randomBytes(16);
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
    return BinaryValue.fromBytes(SUBTYPE_UUID, bytes);
  }
  if (typeof text !== 'string' || !UUID_TEXT.test(text)) {
    throw new TypeError('UUID() takes 32 hex digits, with or without dashes.');
  }
  return BinaryValue.fromBytes(
    SUBTYPE_UUID,
    hexToBytes(text.replaceAll('-', '')) ?? new Uint8Array(),
  );
}

export function makeHexData(subtype: number, hex: string): BinaryValue {
  const bytes = typeof hex === 'string' ? hexToBytes(hex) : undefined;
  if (!bytes) throw new TypeError('HexData() takes an even number of hex digits.');
  return BinaryValue.fromBytes(subtype, bytes);
}

export function makeMd5(hex: string): BinaryValue {
  if (typeof hex !== 'string' || !/^[0-9a-fA-F]{32}$/.test(hex)) {
    throw new TypeError('MD5() takes 32 hex digits.');
  }
  return makeHexData(SUBTYPE_MD5, hex);
}

// Other values ---------------------------------------------------------------

export class TimestampValue implements BsonClassValue {
  readonly t: number;
  readonly i: number;

  constructor(t: number | { t: number; i: number } = 0, i = 0) {
    const [seconds, increment] = typeof t === 'object' && t !== null ? [t.t, t.i] : [t, i];
    for (const part of [seconds, increment]) {
      if (!Number.isInteger(part) || part < 0 || part > UINT32_MAX) {
        throw new RangeError('Timestamp() takes two whole numbers from 0 to 4294967295.');
      }
    }
    this.t = seconds;
    this.i = increment;
  }

  toJSON(): { t: number; i: number } {
    return { t: this.t, i: this.i };
  }

  [SHOW](): string {
    return `Timestamp({ t: ${this.t}, i: ${this.i} })`;
  }

  [CANONICAL](): Record<string, unknown> {
    return { $timestamp: { t: this.t, i: this.i } };
  }
}

export class MinKeyValue implements BsonClassValue {
  [SHOW](): string {
    return 'MinKey()';
  }

  [CANONICAL](): Record<string, unknown> {
    return { $minKey: 1 };
  }
}

export class MaxKeyValue implements BsonClassValue {
  [SHOW](): string {
    return 'MaxKey()';
  }

  [CANONICAL](): Record<string, unknown> {
    return { $maxKey: 1 };
  }
}

export class CodeValue implements BsonClassValue {
  readonly code: string;
  readonly scope: Record<string, unknown> | undefined;

  constructor(code: string | ((...args: never[]) => unknown), scope?: Record<string, unknown>) {
    if (typeof code !== 'string' && typeof code !== 'function') {
      throw new TypeError('Code() takes JavaScript source as a string, or a function.');
    }
    if (
      scope !== undefined &&
      (typeof scope !== 'object' || scope === null || Array.isArray(scope))
    ) {
      throw new TypeError("Code()'s scope must be a document.");
    }
    this.code = typeof code === 'function' ? Function.prototype.toString.call(code) : code;
    this.scope = scope;
  }

  toString(): string {
    return this.code;
  }

  [SHOW](show: ShowNested): string {
    return this.scope
      ? `Code(${quote(this.code)}, ${show(this.scope)})`
      : `Code(${quote(this.code)})`;
  }

  [CANONICAL](): Record<string, unknown> {
    return this.scope ? { $code: this.code, $scope: new Nested(this.scope) } : { $code: this.code };
  }
}

export class DBRefValue implements BsonClassValue {
  constructor(
    readonly collection: string,
    readonly oid: unknown,
    readonly db?: string,
  ) {
    if (typeof collection !== 'string' || collection === '') {
      throw new TypeError('DBRef() takes a collection name, then an id.');
    }
    if (db !== undefined && typeof db !== 'string')
      throw new TypeError("DBRef()'s database must be text.");
  }

  [SHOW](show: ShowNested): string {
    const db = this.db === undefined ? '' : `, ${quote(this.db)}`;
    return `DBRef(${quote(this.collection)}, ${show(this.oid)}${db})`;
  }

  [CANONICAL](): Record<string, unknown> {
    const ref: Record<string, unknown> = { $ref: this.collection, $id: new Nested(this.oid) };
    if (this.db !== undefined) ref['$db'] = this.db;
    return ref;
  }
}

/** A regular expression with options JavaScript cannot hold (`x`, `l`). */
export class BSONRegExpValue implements BsonClassValue {
  readonly pattern: string;
  readonly options: string;

  constructor(pattern: string, options = '') {
    if (typeof pattern !== 'string' || typeof options !== 'string') {
      throw new TypeError('BSONRegExp() takes a pattern and options as text.');
    }
    if ([...options].some((option) => !REGEX_OPTIONS.includes(option))) {
      throw new TypeError(`BSONRegExp() options are some of "${REGEX_OPTIONS}".`);
    }
    this.pattern = pattern;
    this.options = [...new Set(options)].sort().join('');
  }

  [SHOW](): string {
    return `BSONRegExp(${quote(this.pattern)}, ${quote(this.options)})`;
  }

  [CANONICAL](): Record<string, unknown> {
    return { $regularExpression: { pattern: this.pattern, options: this.options } };
  }
}

/** The options of a JavaScript RegExp that BSON keeps, sorted ("g", "y" and "d" have no BSON meaning). */
export function regexOptions(regex: RegExp): string {
  return [...regex.flags]
    .filter((flag) => REGEX_OPTIONS.includes(flag))
    .sort()
    .join('');
}

/** A deprecated BSON symbol, kept as read. */
export class BSONSymbolValue implements BsonClassValue {
  constructor(readonly value: string) {
    if (typeof value !== 'string') throw new TypeError('BSONSymbol() takes text.');
  }

  toString(): string {
    return this.value;
  }

  [SHOW](): string {
    return `BSONSymbol(${quote(this.value)})`;
  }

  [CANONICAL](): Record<string, unknown> {
    return { $symbol: this.value };
  }
}

/** A deprecated DBPointer, kept as read. */
export class DBPointerValue implements BsonClassValue {
  constructor(
    readonly namespace: string,
    readonly oid: ObjectIdValue,
  ) {
    if (typeof namespace !== 'string' || !(oid instanceof ObjectIdValue)) {
      throw new TypeError('DBPointer() takes a namespace and an ObjectId.');
    }
  }

  [SHOW](show: ShowNested): string {
    return `DBPointer(${quote(this.namespace)}, ${show(this.oid)})`;
  }

  [CANONICAL](): Record<string, unknown> {
    return { $dbPointer: { $ref: this.namespace, $id: new Nested(this.oid) } };
  }
}

/** A date outside JavaScript's range (beyond ±8.64e15 ms), kept exactly. */
export class LongDateValue implements BsonClassValue {
  readonly #ms: bigint;

  constructor(ms: string | bigint) {
    this.#ms = toInt64(ms);
  }

  toString(): string {
    return this.#ms.toString();
  }

  [SHOW](): string {
    return `LongDate(${quote(this.#ms.toString())})`;
  }

  [CANONICAL](): Record<string, unknown> {
    return { $date: { $numberLong: this.#ms.toString() } };
  }
}

/** A date from its milliseconds, as a Date when JavaScript can hold it. */
export function dateFromMs(ms: bigint): Date | LongDateValue {
  return ms >= -BigInt(DATE_RANGE_MS) && ms <= BigInt(DATE_RANGE_MS)
    ? new Date(Number(ms))
    : new LongDateValue(ms);
}

/** `ISODate()`: now; `ISODate("2026-11-03T10:00:00Z")`: that moment. */
export function makeIsoDate(text?: string): Date {
  if (text === undefined) return new Date();
  const date = typeof text === 'string' ? new Date(text) : new Date(Number.NaN);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError('ISODate() takes a date such as "2026-11-03" or "2026-11-03T10:00:00Z".');
  }
  return date;
}

const BSON_CLASSES = [
  ObjectIdValue,
  Int32Value,
  LongValue,
  DoubleValue,
  Decimal128Value,
  BinaryValue,
  TimestampValue,
  MinKeyValue,
  MaxKeyValue,
  CodeValue,
  DBRefValue,
  BSONRegExpValue,
  BSONSymbolValue,
  DBPointerValue,
  LongDateValue,
] as const;

/** Whether a value is one of the shell's BSON values (by class, not by shape). */
export function isBsonClassValue(value: unknown): value is BsonClassValue {
  return BSON_CLASSES.some((type) => value instanceof type);
}
