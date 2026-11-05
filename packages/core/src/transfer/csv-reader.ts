// SPDX-License-Identifier: GPL-3.0-or-later

import { csvDelimiters, MAX_CSV_COLUMNS, type CsvDelimiter } from '@burrowly/shared';
import { FileFormatError, type FileErrorCode } from './file-error';
import { TextChunkDecoder } from './text-chunks';

/** The most characters one cell may hold: a document cannot hold more. */
export const MAX_CSV_CELL_LENGTH = 16 * 1024 * 1024;
/** The most characters one row may hold, so that wide rows of large cells stay bounded. */
export const MAX_CSV_ROW_LENGTH = 48 * 1024 * 1024;

export { csvDelimiters, type CsvDelimiter };

const QUOTE = 0x22;
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;

/** One row's cells, not yet read, and where it starts in the file. */
export interface CsvRow {
  cells: string[];
  /** Counts data rows from 1: a header row is 0. */
  document: number;
  line: number;
  /** The first cell with text after its closing quote: the row cannot be trusted. */
  badQuote?: number;
}

export interface CsvLimits {
  maxCell?: number;
  maxRow?: number;
  maxColumns?: number;
}

/** Inside a row: what the next character means. */
type Place = 'cellStart' | 'plain' | 'quoted' | 'afterQuote';

/**
 * Finds the rows in CSV text as it arrives, by RFC 4180, holding only the
 * row being read. Lines may end in CRLF, LF or CR. A quote inside an
 * unquoted cell is an ordinary character, and blank lines are not rows.
 *
 * A limit passed, or a quote never closed, means the rows are lost, so
 * `push` and `finish` throw `FileFormatError` and the file cannot go on.
 * Rows that came before it in the same text are returned first.
 */
export class CsvRowSplitter {
  private readonly delimiter: number;
  private readonly maxCell: number;
  private readonly maxRow: number;
  private readonly maxColumns: number;
  private place: Place = 'cellStart';
  private cells: string[] = [];
  private cell = '';
  private rowLength = 0;
  private wasQuoted = false;
  private badQuote: number | undefined;
  /** The line ended in CR: a line feed right after it belongs to the same break. */
  private skipLineFeed = false;
  private quotedReturn = false;
  private line = 1;
  private startLine = 1;
  private next: number;
  private fault: FileFormatError | undefined;

  constructor(
    delimiter: CsvDelimiter,
    { header = false, limits = {} }: { header?: boolean; limits?: CsvLimits } = {},
  ) {
    this.delimiter = delimiter.charCodeAt(0);
    this.maxCell = limits.maxCell ?? MAX_CSV_CELL_LENGTH;
    this.maxRow = limits.maxRow ?? MAX_CSV_ROW_LENGTH;
    this.maxColumns = limits.maxColumns ?? MAX_CSV_COLUMNS;
    this.next = header ? 0 : 1;
  }

  /** The row reading has reached. Text that will not decode is at most a chunk past it. */
  get position() {
    return { document: this.next, line: this.startLine };
  }

  push(text: string): CsvRow[] {
    if (this.fault) throw this.fault;
    const rows: CsvRow[] = [];
    try {
      this.read(text, rows);
    } catch (error: unknown) {
      // The rows before a fault are good: they go out now, and the fault with the next call.
      if (rows.length === 0 || !(error instanceof FileFormatError)) throw error;
      this.fault = error;
    }
    return rows;
  }

  private read(text: string, rows: CsvRow[]): void {
    let at = 0;
    while (at < text.length) {
      if (this.skipLineFeed) {
        this.skipLineFeed = false;
        if (text.charCodeAt(at) === LINE_FEED) {
          at += 1;
          continue;
        }
      }
      switch (this.place) {
        case 'cellStart':
          if (text.charCodeAt(at) === QUOTE) {
            this.wasQuoted = true;
            this.place = 'quoted';
            at += 1;
          } else {
            this.place = 'plain';
          }
          break;
        case 'plain':
          at = this.plain(text, at, rows);
          break;
        case 'quoted':
          at = this.quoted(text, at);
          break;
        case 'afterQuote':
          at = this.afterQuote(text, at, rows);
          break;
      }
    }
  }

  /** The file has ended: a last row needs no line break, but a quote must be closed. */
  finish(): CsvRow[] {
    if (this.fault) throw this.fault;
    if (this.place === 'quoted') this.fail('unterminatedString');
    const rows: CsvRow[] = [];
    this.endRow(rows);
    return rows;
  }

  private fail(code: FileErrorCode): never {
    throw new FileFormatError(code, { ...this.position, column: this.cells.length + 1 });
  }

  private take(text: string, from: number, to: number): void {
    const length = to - from;
    if (this.cell.length + length > this.maxCell || this.rowLength + length > this.maxRow) {
      this.fail('tooLong');
    }
    this.cell += text.slice(from, to);
    this.rowLength += length;
  }

  private plain(text: string, from: number, rows: CsvRow[]): number {
    let at = from;
    for (; at < text.length; at++) {
      const unit = text.charCodeAt(at);
      if (unit === this.delimiter || unit === LINE_FEED || unit === CARRIAGE_RETURN) break;
    }
    this.take(text, from, at);
    return at < text.length ? this.endCell(text, at, rows) : at;
  }

  private quoted(text: string, from: number): number {
    const quote = text.indexOf('"', from);
    const end = quote === -1 ? text.length : quote;
    this.take(text, from, end);
    this.countLines(text, from, end);
    if (quote === -1) return end;
    this.quotedReturn = false;
    this.place = 'afterQuote';
    return quote + 1;
  }

  private afterQuote(text: string, at: number, rows: CsvRow[]): number {
    const unit = text.charCodeAt(at);
    if (unit === QUOTE) {
      this.take(text, at, at + 1);
      this.place = 'quoted';
      return at + 1;
    }
    if (unit === this.delimiter || unit === LINE_FEED || unit === CARRIAGE_RETURN) {
      return this.endCell(text, at, rows);
    }
    this.badQuote ??= this.cells.length + 1;
    this.place = 'plain';
    return at;
  }

  /** Line breaks inside quotes are text, but positions still count them. */
  private countLines(text: string, from: number, to: number): void {
    for (let at = from; at < to; at++) {
      const unit = text.charCodeAt(at);
      if (unit === CARRIAGE_RETURN || (unit === LINE_FEED && !this.quotedReturn)) this.line += 1;
      this.quotedReturn = unit === CARRIAGE_RETURN;
    }
  }

  /** The cell ends at this delimiter or line break. */
  private endCell(text: string, at: number, rows: CsvRow[]): number {
    const unit = text.charCodeAt(at);
    if (unit === this.delimiter) {
      this.addCell();
      this.place = 'cellStart';
      return at + 1;
    }
    this.endRow(rows);
    this.line += 1;
    this.startLine = this.line;
    this.skipLineFeed = unit === CARRIAGE_RETURN;
    return at + 1;
  }

  private addCell(): void {
    if (this.cells.length >= this.maxColumns) this.fail('tooManyColumns');
    this.cells.push(this.cell);
    this.cell = '';
    this.wasQuoted = false;
  }

  private endRow(rows: CsvRow[]): void {
    const blank = this.cells.length === 0 && this.cell === '' && !this.wasQuoted;
    if (!blank) {
      this.addCell();
      rows.push({
        cells: this.cells,
        document: this.next,
        line: this.startLine,
        ...(this.badQuote !== undefined && { badQuote: this.badQuote }),
      });
      this.next += 1;
    }
    this.cells = [];
    this.rowLength = 0;
    this.badQuote = undefined;
    this.place = 'cellStart';
  }
}

/** Reads a CSV file's chunks into rows, keeping its header row apart. */
export class CsvRowReader {
  private readonly text = new TextChunkDecoder();
  private readonly splitter: CsvRowSplitter;
  /** The file's first row, when it has a header and that row has been read. */
  header: string[] | undefined;

  constructor(delimiter: CsvDelimiter, options: { header: boolean; limits?: CsvLimits }) {
    this.splitter = new CsvRowSplitter(delimiter, options);
  }

  push(chunk: Uint8Array): CsvRow[] {
    return this.dataRows(this.splitter.push(this.decode(() => this.text.push(chunk))));
  }

  finish(): CsvRow[] {
    const rows = this.splitter.push(this.decode(() => this.text.finish()));
    return this.dataRows([...rows, ...this.splitter.finish()]);
  }

  private decode(read: () => string): string {
    try {
      return read();
    } catch {
      const code = this.text.encoding === 'utf-8' ? 'invalidUtf8' : 'invalidUtf16';
      throw new FileFormatError(code, this.splitter.position);
    }
  }

  private dataRows(rows: CsvRow[]): CsvRow[] {
    const [first] = rows;
    if (first?.document !== 0) return rows;
    if (first.badQuote !== undefined) {
      const { document, line, badQuote: column } = first;
      throw new FileFormatError('badQuote', { document, line, column });
    }
    this.header = first.cells;
    return rows.slice(1);
  }
}

/**
 * Which delimiter a sample of a file uses: the one that splits every row
 * into the same number of cells, and the most of them. A comma when none
 * does. The sample may end inside a row.
 */
export function detectCsvDelimiter(sample: string): CsvDelimiter {
  let best: CsvDelimiter = ',';
  let bestWidth = 1;
  for (const delimiter of csvDelimiters) {
    const width = rowWidth(delimiter, sample);
    if (width > bestWidth) {
      best = delimiter;
      bestWidth = width;
    }
  }
  return best;
}

/** How many cells every whole row of the sample has; 0 when they differ. */
function rowWidth(delimiter: CsvDelimiter, sample: string): number {
  const splitter = new CsvRowSplitter(delimiter);
  try {
    let rows = splitter.push(sample);
    if (rows.length === 0) rows = splitter.finish();
    const width = rows[0]?.cells.length ?? 0;
    return rows.every((row) => row.cells.length === width) ? width : 0;
  } catch (error: unknown) {
    if (error instanceof FileFormatError) return 0;
    throw error;
  }
}
