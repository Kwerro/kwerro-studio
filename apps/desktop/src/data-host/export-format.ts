// SPDX-License-Identifier: GPL-3.0-or-later

import { dateText, toExtendedJsonText, type BsonDocument, type BsonValue } from '@burrowly/core';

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

/** A reference to another document: one value, not fields to spread over columns. */
const isDbRef = ({ fields }: BsonDocument): boolean =>
  fields[0]?.[0] === '$ref' && fields[1]?.[0] === '$id';

const isNested = (value: BsonValue): value is BsonDocument =>
  value.type === 'document' && value.fields.length > 0 && !isDbRef(value);

/**
 * One value as a CSV cell. Strings, numbers, booleans, dates, ObjectIds and
 * decimals are written plainly; arrays and other BSON types as relaxed
 * Extended JSON, so nothing is lost. Null is `null`; a missing field is an
 * empty cell.
 */
export function csvCell(value: BsonValue, formulaProtection: boolean): string {
  switch (value.type) {
    case 'string':
      return formulaProtection ? protectFormula(value.value) : value.value;
    case 'null':
      return 'null';
    // The deprecated BSON undefined: like a missing field.
    case 'undefined':
      return '';
    case 'boolean':
      return String(value.value);
    case 'date':
      return dateText(value.ms);
    case 'objectId':
      return value.hex;
    case 'double':
      return String(Number(value.value));
    case 'int32':
    case 'int64':
    case 'decimal128':
      return value.value;
    default: {
      const text = toExtendedJsonText(value, 'relaxed');
      return formulaProtection ? protectFormula(text) : text;
    }
  }
}

/**
 * A document as CSV cells by field path: nested documents become dotted
 * paths (`address.city`); an empty nested document is the cell `{}`.
 */
export function flattenDocument(
  document: BsonDocument,
  formulaProtection: boolean,
  prefix = '',
  cells: Map<string, string> = new Map(),
): Map<string, string> {
  for (const [key, value] of document.fields) {
    const path = `${prefix}${key}`;
    if (isNested(value)) {
      flattenDocument(value, formulaProtection, `${path}.`, cells);
    } else {
      cells.set(path, csvCell(value, formulaProtection));
    }
  }
  return cells;
}
