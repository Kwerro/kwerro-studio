// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, type Document } from 'mongodb';

/** Text a spreadsheet would read as a formula (or a cell control character). */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * Prefixes text that a spreadsheet would run as a formula with an
 * apostrophe, which spreadsheets show as text and do not run. Only text
 * cells are touched: a negative number stays a number.
 */
export function protectFormula(text: string): string {
  return FORMULA_START.test(text) ? `'${text}` : text;
}

/** A CSV field: quoted when it holds a comma, a quote or a line break (RFC 4180). */
export function csvField(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const isNested = (value: unknown): value is Document =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof Date) &&
  !('_bsontype' in value);

/**
 * One value as a CSV cell. Strings, numbers, booleans, dates, ObjectIds and
 * decimals are written plainly; arrays and other BSON types as relaxed
 * Extended JSON, so nothing is lost. Null is `null`; a missing field is an
 * empty cell.
 */
export function csvCell(value: unknown, formulaProtection: boolean): string {
  if (typeof value === 'string') return formulaProtection ? protectFormula(value) : value;
  if (value === null) return 'null';
  // The deprecated BSON undefined: like a missing field.
  if (value === undefined) return '';
  if (typeof value === 'boolean') return String(value);
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  }
  if (typeof value === 'object' && '_bsontype' in value) {
    switch ((value as { _bsontype: string })._bsontype) {
      case 'ObjectId':
        return (value as BSON.ObjectId).toHexString();
      case 'Int32':
      case 'Double':
        return String((value as BSON.Int32 | BSON.Double).value);
      case 'Long':
      case 'Decimal128':
        return (value as BSON.Long | BSON.Decimal128).toString();
    }
  }
  const text = BSON.EJSON.stringify(value, { relaxed: true });
  return formulaProtection ? protectFormula(text) : text;
}

/**
 * A document as CSV cells by field path: nested documents become dotted
 * paths (`address.city`); an empty nested document is the cell `{}`.
 */
export function flattenDocument(
  document: Document,
  formulaProtection: boolean,
  prefix = '',
  cells: Map<string, string> = new Map(),
): Map<string, string> {
  for (const [key, value] of Object.entries(document)) {
    const path = `${prefix}${key}`;
    if (isNested(value) && Object.keys(value).length > 0) {
      flattenDocument(value, formulaProtection, `${path}.`, cells);
    } else {
      cells.set(path, csvCell(value, formulaProtection));
    }
  }
  return cells;
}
