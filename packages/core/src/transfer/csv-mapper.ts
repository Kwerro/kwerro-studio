// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonDocument, BsonValue } from '../ejson/value';
import { DOES_NOT_FIT, readCsvCell, unprotectFormula, type CsvValueType } from './csv-cell';
import type { CsvRow } from './csv-reader';
import { buildFields, compilePaths, FieldMappingError } from './field-mapping';
import { FileFormatError } from './file-error';

/** Where one file column goes. A column no mapping names is skipped. */
export interface CsvColumnMapping {
  /** The column's place in the file, from 0. */
  column: number;
  target: string;
  type: CsvValueType;
}

/** The field name for each column: the header's text, or `field1`, `field2` and so on. */
export function csvFieldNames(
  header: readonly string[] | undefined,
  width: number,
  ownExport: boolean,
): string[] {
  return Array.from({ length: width }, (_, column) => {
    const name = header?.[column]?.trim() ?? '';
    return (ownExport ? unprotectFormula(name) : name) || `field${column + 1}`;
  });
}

/**
 * Turns rows into documents by a mapping, in the mapping's order. Faults
 * throw `FileFormatError` for that row alone, and the file can go on: text
 * after a closing quote, a row of another width, a value that does not fit
 * its column.
 */
export class CsvRowMapper {
  private readonly tree;

  constructor(
    private readonly columns: readonly CsvColumnMapping[],
    private readonly width: number,
    private readonly ownExport: boolean,
  ) {
    this.tree = compilePaths(columns.map(({ target }) => target));
    const outside = columns.findIndex(({ column }) => column < 0 || column >= width);
    if (outside !== -1) throw new FieldMappingError([{ index: outside, code: 'unknownColumn' }]);
  }

  /** The row's document; undefined when no mapped cell holds anything. */
  read({ cells, document, line, badQuote }: CsvRow): BsonDocument | undefined {
    if (badQuote !== undefined) {
      throw new FileFormatError('badQuote', { document, line, column: badQuote });
    }
    if (cells.length !== this.width) {
      throw new FileFormatError('wrongColumnCount', { document, line });
    }
    const values = this.columns.map(({ column, type }): BsonValue | undefined => {
      const value = readCsvCell(cells[column] ?? '', type, { ownExport: this.ownExport });
      if (value === DOES_NOT_FIT) {
        throw new FileFormatError('valueDoesNotFit', { document, line, column: column + 1 });
      }
      return value;
    });
    const fields = buildFields(this.tree, values);
    return fields.length > 0 ? { type: 'document', fields } : undefined;
  }
}
