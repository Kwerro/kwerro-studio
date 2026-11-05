// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonValue } from '../ejson/value';
import {
  dateFromMs,
  doubleText,
  isDecimalText,
  isObjectIdHex,
  parseIsoDate,
} from '../query/scalars';
import { parseJsonFileValue } from './json-document';

/*
 * What the text of a CSV cell means. A type chosen by hand reads anything
 * that can spell it. Inference is stricter, so that a column only becomes a
 * type when no value would change on the way: `007` is a code, not 7.
 */

export const csvValueTypes = [
  'string',
  'boolean',
  'int32',
  'int64',
  'double',
  'decimal128',
  'objectId',
  'date',
  'json',
] as const;
export type CsvValueType = (typeof csvValueTypes)[number];

/** Rows looked at to choose each column's type. */
export const CSV_INFERENCE_ROWS = 1000;

const INT32_MIN = -(2n ** 31n);
const INT32_MAX = 2n ** 31n - 1n;
const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

const BOOLEAN = /^(?:true|false)$/i;
/** Leading zeros are allowed, but no more digits than an Int64 can have. */
const ANY_INTEGER = /^[+-]?0*\d{1,19}$/;
const ANY_DOUBLE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const DOUBLE_SPECIAL = /^(?:NaN|[+-]?Infinity)$/;
const OUT_OF_RANGE_DATE = /^(-?\d{1,19}) ms$/;
/** Text a CSV export protected from spreadsheets with an apostrophe. */
const PROTECTED_FORMULA = /^'[=+\-@\t\r]/;

const STRICT_INTEGER = /^(?:0|-?[1-9]\d{0,18})$/;
const STRICT_DOUBLE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
/** Digits alone: too many for an Int64 is a code, even if a double could round to it. */
const WHOLE_NUMBER = /^-?\d+$/;
const STRICT_OBJECT_ID = /^(?=.*[a-f])[0-9a-f]{24}$/;
/** A time must say its zone, and no finer than a date can store. */
const STRICT_DATE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

const inRange = (value: bigint, min: bigint, max: bigint) => value >= min && value <= max;

/** Not a value of the column's type, unlike `undefined`, which is a missing field. */
export const DOES_NOT_FIT = Symbol('does not fit');

function readInteger(cell: string, min: bigint, max: bigint): string | typeof DOES_NOT_FIT {
  if (!ANY_INTEGER.test(cell)) return DOES_NOT_FIT;
  const value = BigInt(cell);
  return inRange(value, min, max) ? String(value) : DOES_NOT_FIT;
}

function readDouble(cell: string): BsonValue | typeof DOES_NOT_FIT {
  if (DOUBLE_SPECIAL.test(cell)) return { type: 'double', value: doubleText(Number(cell)) };
  if (!ANY_DOUBLE.test(cell)) return DOES_NOT_FIT;
  const value = Number(cell);
  const vanished = value === 0 && /[1-9]/.test(cell.replace(/[eE].*$/, ''));
  if (!Number.isFinite(value) || vanished) return DOES_NOT_FIT;
  return { type: 'double', value: doubleText(value) };
}

function readDate(cell: string): BsonValue | typeof DOES_NOT_FIT {
  const outside = OUT_OF_RANGE_DATE.exec(cell)?.[1];
  if (outside !== undefined) {
    const ms = BigInt(outside);
    return inRange(ms, INT64_MIN, INT64_MAX) ? { type: 'date', ms: String(ms) } : DOES_NOT_FIT;
  }
  const ms = parseIsoDate(cell);
  return (ms === undefined ? undefined : dateFromMs(ms)) ?? DOES_NOT_FIT;
}

function readJson(cell: string): BsonValue | typeof DOES_NOT_FIT {
  const parsed = parseJsonFileValue(cell);
  return parsed.ok ? parsed.value : DOES_NOT_FIT;
}

/** Undoes what a CSV export does to text that a spreadsheet would run as a formula. */
export function unprotectFormula(cell: string): string {
  return PROTECTED_FORMULA.test(cell) ? cell.slice(1) : cell;
}

export interface CsvCellOptions {
  /**
   * The file is a Burrowly CSV export: apostrophes that protected formulas
   * are removed, and `null` is null even in a text column. Text that really
   * was `null`, or began with an apostrophe, cannot be told apart.
   */
  ownExport: boolean;
}

/** One cell as a value of its column's type. An empty cell is a missing field. */
export function readCsvCell(
  cell: string,
  type: CsvValueType,
  { ownExport }: CsvCellOptions,
): BsonValue | undefined | typeof DOES_NOT_FIT {
  if (cell === '') return undefined;
  if (cell === 'null' && (type !== 'string' || ownExport)) return { type: 'null' };
  const text = ownExport ? unprotectFormula(cell) : cell;
  switch (type) {
    case 'string':
      return { type: 'string', value: text };
    case 'boolean':
      return BOOLEAN.test(cell)
        ? { type: 'boolean', value: cell.toLowerCase() === 'true' }
        : DOES_NOT_FIT;
    case 'int32':
    case 'int64': {
      const [min, max] = type === 'int32' ? [INT32_MIN, INT32_MAX] : [INT64_MIN, INT64_MAX];
      const value = readInteger(cell, min, max);
      return value === DOES_NOT_FIT ? value : { type, value };
    }
    case 'double':
      return readDouble(cell);
    case 'decimal128':
      return isDecimalText(cell) ? { type, value: cell } : DOES_NOT_FIT;
    case 'objectId':
      return isObjectIdHex(cell) ? { type, hex: cell.toLowerCase() } : DOES_NOT_FIT;
    case 'date':
      return readDate(cell);
    case 'json':
      return readJson(text);
  }
}

/** The digits that carry a number's value, without its sign, point, exponent or outer zeros. */
const significantDigits = (text: string) =>
  text
    .replace(/[eE].*$/, '')
    .replace(/[-.]/g, '')
    .replace(/^0+/, '')
    .replace(/0+$/, '');

/** Whether a double keeps every digit written: a double holds about 16. */
function isExactDouble(cell: string): boolean {
  const value = Number(cell);
  return Number.isFinite(value) && significantDigits(cell) === significantDigits(String(value));
}

/** Types inference can choose, narrowest first. Otherwise a column is text. */
const INFERRED_TYPES = ['boolean', 'int32', 'int64', 'double', 'objectId', 'date'] as const;
type InferredType = (typeof INFERRED_TYPES)[number];

const bit = (type: InferredType) => 1 << INFERRED_TYPES.indexOf(type);
const ANY_TYPE = (1 << INFERRED_TYPES.length) - 1;

/** The types a cell could belong to, as bits. */
function typesOf(cell: string): number {
  if (BOOLEAN.test(cell)) return bit('boolean');
  if (STRICT_OBJECT_ID.test(cell)) return bit('objectId');
  if (STRICT_DATE.test(cell)) return parseIsoDate(cell) === undefined ? 0 : bit('date');
  if (!STRICT_DOUBLE.test(cell)) return 0;
  const double = isExactDouble(cell) ? bit('double') : 0;
  if (!STRICT_INTEGER.test(cell)) return WHOLE_NUMBER.test(cell) && cell !== '-0' ? 0 : double;
  const value = BigInt(cell);
  if (inRange(value, INT32_MIN, INT32_MAX)) return bit('int32') | bit('int64') | double;
  return inRange(value, INT64_MIN, INT64_MAX) ? bit('int64') | double : double;
}

/**
 * Chooses each column's type from the rows it is shown: the narrowest that
 * fits every value. Holds one number per column, never the rows. Empty and
 * `null` cells say nothing; a column with nothing else is text.
 */
export class CsvTypeInference {
  private readonly types: number[];
  private readonly seen: boolean[];

  constructor(width: number) {
    this.types = new Array<number>(width).fill(ANY_TYPE);
    this.seen = new Array<boolean>(width).fill(false);
  }

  add(cells: readonly string[]): void {
    cells.forEach((cell, column) => {
      if (cell === '' || cell === 'null') return;
      this.seen[column] = true;
      this.types[column] = (this.types[column] ?? 0) & typesOf(cell);
    });
  }

  result(): CsvValueType[] {
    return this.types.map((types, column) => {
      if (!this.seen[column]) return 'string';
      return INFERRED_TYPES.find((type) => (types & bit(type)) !== 0) ?? 'string';
    });
  }
}
