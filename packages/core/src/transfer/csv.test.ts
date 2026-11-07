// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { toExtendedJsonText } from '../ejson/text';
import type { BsonDocument } from '../ejson/value';
import {
  CSV_INFERENCE_ROWS,
  CsvTypeInference,
  DOES_NOT_FIT,
  readCsvCell,
  type CsvValueType,
} from './csv-cell';
import { CsvRowMapper, csvFieldNames } from './csv-mapper';
import {
  CsvRowReader,
  CsvRowSplitter,
  detectCsvDelimiter,
  type CsvDelimiter,
  type CsvLimits,
  type CsvRow,
} from './csv-reader';
import { FieldMappingError } from './field-mapping';
import { FileFormatError } from './file-error';
import { parseJsonFileValue } from './json-document';
import { TextChunkDecoder } from './text-chunks';

declare const TextEncoder: new () => { encode: (text: string) => Uint8Array };

const encode = (text: string) => new TextEncoder().encode(text);

interface SplitOptions {
  chunk?: number;
  delimiter?: CsvDelimiter;
  limits?: CsvLimits;
}

function split(
  text: string,
  { chunk = text.length || 1, delimiter = ',', limits = {} }: SplitOptions = {},
): CsvRow[] {
  const splitter = new CsvRowSplitter(delimiter, { limits });
  const rows: CsvRow[] = [];
  for (let at = 0; at < text.length; at += chunk) {
    rows.push(...splitter.push(text.slice(at, at + chunk)));
  }
  rows.push(...splitter.finish());
  return rows;
}

const cells = (text: string, options?: SplitOptions) =>
  split(text, options).map((row) => row.cells);

function failure(read: () => unknown): FileFormatError {
  try {
    read();
  } catch (error: unknown) {
    if (error instanceof FileFormatError) return error;
    throw error;
  }
  throw new Error('expected a FileFormatError');
}

function inferred(...columns: string[][]): CsvValueType[] {
  const inference = new CsvTypeInference(columns.length);
  const height = Math.max(...columns.map((column) => column.length));
  for (let row = 0; row < height; row++) {
    inference.add(columns.map((column) => column[row] ?? ''));
  }
  return inference.result();
}

const inferOne = (...cell: string[]) => inferred(cell)[0];

const options = { ownExport: false };

describe('CsvRowSplitter', () => {
  it('reads plain and quoted cells', () => {
    expect(cells('a,b\n1,2\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(cells('"a,b","c""d","e\nf"\n')).toEqual([['a,b', 'c"d', 'e\nf']]);
  });

  it('accepts every line ending, and a last row without one', () => {
    const expected = [['a'], ['b'], ['c']];
    expect(cells('a\r\nb\r\nc\r\n')).toEqual(expected);
    expect(cells('a\nb\nc')).toEqual(expected);
    expect(cells('a\rb\rc\r')).toEqual(expected);
  });

  it('keeps line breaks inside quotes exactly', () => {
    expect(cells('"a\r\nb\rc\nd"')).toEqual([['a\r\nb\rc\nd']]);
  });

  it('keeps empty cells, and does not count blank lines as rows', () => {
    expect(cells('a,,\n\n\r\n,,b\n')).toEqual([
      ['a', '', ''],
      ['', '', 'b'],
    ]);
    expect(cells('')).toEqual([]);
    expect(cells('\n\n')).toEqual([]);
    expect(cells('""\n')).toEqual([['']]);
    expect(cells('a,')).toEqual([['a', '']]);
  });

  it('keeps a quote inside an unquoted cell, and spaces around cells', () => {
    expect(cells('5" disk, "x"\n')).toEqual([['5" disk', ' "x"']]);
  });

  it('gives the same rows however the text is cut', () => {
    const text = 'a,"b ""q""\r\nc",d\r\n\r\ne,,"f"\rg\n"h","",\r\nlast,"é😀"';
    const whole = split(text);
    for (let chunk = 1; chunk < text.length; chunk++) {
      expect(split(text, { chunk })).toEqual(whole);
    }
  });

  it('numbers rows and the lines they start on', () => {
    const rows = split('a\n\n"b\nc\r\nd"\ne\r\n\r\nf');
    expect(rows.map(({ document, line }) => [document, line])).toEqual([
      [1, 1],
      [2, 3],
      [3, 6],
      [4, 8],
    ]);
  });

  it('marks text after a closing quote, and goes on', () => {
    const [bad, next] = split('x,"a"b,"c"d\nnext\n');
    expect(bad?.badQuote).toBe(2);
    expect(next).toEqual({ cells: ['next'], document: 2, line: 2 });
  });

  it('uses the delimiter it is given', () => {
    expect(cells('a;"b;c";d\n', { delimiter: ';' })).toEqual([['a', 'b;c', 'd']]);
    expect(cells('a\t"b\tc"\n', { delimiter: '\t' })).toEqual([['a', 'b\tc']]);
  });

  it('stops at a quote that is never closed', () => {
    const error = failure(() => split('a,b\nc,"d\ne,f\n'));
    expect(error.code).toBe('unterminatedString');
    expect(error.position).toEqual({ document: 2, line: 2, column: 2 });
  });

  it('stops holding a cell that never ends, while it is still arriving', () => {
    const limits = { maxCell: 8 };
    expect(cells('12345678,x', { limits })).toEqual([['12345678', 'x']]);
    for (const text of ['123456789', '"123456789', '"12345678""']) {
      const splitter = new CsvRowSplitter(',', { limits });
      const error = failure(() => {
        for (const char of text) splitter.push(char);
      });
      expect(error.code).toBe('tooLong');
    }
  });

  it('stops at a row too long as a whole, with no cell too long', () => {
    const limits = { maxRow: 8 };
    expect(cells('1234,5678', { limits })).toEqual([['1234', '5678']]);
    expect(failure(() => split('1234,5678,9', { limits })).code).toBe('tooLong');
    // The count starts again with each row.
    expect(cells('1234,5678\n1234,5678\n', { limits })).toHaveLength(2);
  });

  it('stops at too many columns', () => {
    const limits = { maxColumns: 3 };
    expect(cells('a,b,c', { limits })).toEqual([['a', 'b', 'c']]);
    const error = failure(() => split('a,b,c,d', { limits }));
    expect(error.code).toBe('tooManyColumns');
    expect(error.position.column).toBe(4);
  });

  it('holds no file contents in its errors', () => {
    const error = failure(() => split('secret,"secret'));
    expect(JSON.stringify(error)).not.toContain('secret');
    expect(error.message).not.toContain('secret');
  });
});

describe('a fault after good rows in the same text', () => {
  const limits = { maxCell: 4 };

  it('gives the rows first, then the fault', () => {
    const splitter = new CsvRowSplitter(',', { limits });
    expect(splitter.push('a,b\nc,d\ntoo long,e\n')).toHaveLength(2);
    expect(() => splitter.finish()).toThrow(FileFormatError);
    expect(() => splitter.push('f,g\n')).toThrow(FileFormatError);
  });

  it('throws at once when nothing came before', () => {
    expect(() => new CsvRowSplitter(',', { limits }).push('too long,e\n')).toThrow(FileFormatError);
  });
});

describe('TextChunkDecoder and CsvRowReader', () => {
  const utf16 = (text: string, littleEndian: boolean) => {
    const bytes = new Uint8Array(2 + text.length * 2);
    const view = new DataView(bytes.buffer);
    view.setUint16(0, 0xfeff, littleEndian);
    for (let at = 0; at < text.length; at++) {
      view.setUint16(2 + at * 2, text.charCodeAt(at), littleEndian);
    }
    return bytes;
  };

  function read(bytes: Uint8Array, chunk = bytes.length || 1, header = true) {
    const reader = new CsvRowReader(',', { header });
    const rows: CsvRow[] = [];
    for (let at = 0; at < bytes.length; at += chunk) {
      rows.push(...reader.push(bytes.subarray(at, at + chunk)));
    }
    rows.push(...reader.finish());
    return { header: reader.header, rows };
  }

  const text = 'naïve,😀\n1,é\n';
  const expected = {
    header: ['naïve', '😀'],
    rows: [{ cells: ['1', 'é'], document: 1, line: 2 }],
  };

  it('reads UTF-8 with and without a mark, and UTF-16 by its mark, in any chunks', () => {
    const marked = new Uint8Array([0xef, 0xbb, 0xbf, ...encode(text)]);
    for (const bytes of [encode(text), marked, utf16(text, true), utf16(text, false)]) {
      for (const chunk of [1, 2, 3, 5, bytes.length]) {
        expect(read(bytes, chunk)).toEqual(expected);
      }
    }
  });

  it('reads files shorter than a byte order mark', () => {
    expect(read(encode('a'), 1, false).rows[0]?.cells).toEqual(['a']);
    expect(read(new Uint8Array()).rows).toEqual([]);
  });

  it('keeps a mark that is not at the start', () => {
    const decoder = new TextChunkDecoder();
    expect(decoder.push(encode('a﻿b')) + decoder.finish()).toBe('a﻿b');
  });

  it('numbers data rows from 1 with a header, and without one', () => {
    expect(read(encode('a\nb\n')).rows[0]?.document).toBe(1);
    expect(read(encode('a\nb\n'), 1, false).rows.map((row) => row.document)).toEqual([1, 2]);
  });

  it('refuses bytes that are not text, at the chunk they are in', () => {
    const bad = new Uint8Array([...encode('a\nb\n'), 0xff, 0x0a]);
    const error = failure(() => read(bad, 1));
    expect(error.code).toBe('invalidUtf8');
    expect(error.position).toMatchObject({ line: 3 });
    // A chunk fails as a whole, so the position is where that chunk began.
    expect(failure(() => read(bad)).position).toMatchObject({ line: 1 });
  });

  it('refuses a file that stops inside a character', () => {
    const cut = encode('a\n😀').subarray(0, 4);
    expect(failure(() => read(cut)).code).toBe('invalidUtf8');
    const odd = utf16('ab', true).subarray(0, 5);
    expect(failure(() => read(odd)).code).toBe('invalidUtf16');
  });

  it('refuses half a surrogate pair in UTF-16', () => {
    expect(failure(() => read(utf16('a\uD800b', true))).code).toBe('invalidUtf16');
  });

  it('stops at a header it cannot trust', () => {
    expect(failure(() => read(encode('"a"b,c\n1,2\n'))).code).toBe('badQuote');
  });
});

describe('detectCsvDelimiter', () => {
  it('finds the delimiter that splits every row alike', () => {
    expect(detectCsvDelimiter('a,b\n1,2\n')).toBe(',');
    expect(detectCsvDelimiter('a;b;c\n1,5;2,5;3\n')).toBe(';');
    expect(detectCsvDelimiter('a\tb\n1\t2\n')).toBe('\t');
    expect(detectCsvDelimiter('a|b\n1|2\n')).toBe('|');
  });

  it('ignores delimiters inside quotes, and a last row cut short', () => {
    expect(detectCsvDelimiter('"a;b",c\n"d;e",f\n"g;h')).toBe(',');
    expect(detectCsvDelimiter('a;b\n1;2\n3')).toBe(';');
  });

  it('reads a sample of one line with no line break', () => {
    expect(detectCsvDelimiter('a;b;c')).toBe(';');
  });

  it('falls back to a comma', () => {
    expect(detectCsvDelimiter('')).toBe(',');
    expect(detectCsvDelimiter('one column\nof text\n')).toBe(',');
    expect(detectCsvDelimiter('a"b\n')).toBe(',');
  });
});

describe('type inference', () => {
  it('chooses the narrowest type that fits every value', () => {
    expect(inferOne('true', 'False', 'TRUE')).toBe('boolean');
    expect(inferOne('1', '-2147483648', '2147483647')).toBe('int32');
    expect(inferOne('1', '2147483648')).toBe('int64');
    expect(inferOne('-9223372036854775808', '9223372036854775807')).toBe('int64');
    expect(inferOne('1', '2.5')).toBe('double');
    expect(inferOne('1.5e3', '-0.25', '0')).toBe('double');
    expect(inferOne('507f1f77bcf86cd799439011')).toBe('objectId');
    expect(inferOne('2024-05-01', '2024-05-01T10:30:00.250Z')).toBe('date');
    expect(inferOne('2024-05-01T10:30+05:30')).toBe('date');
    expect(inferOne('hello')).toBe('string');
  });

  it('falls to text when the values disagree', () => {
    expect(inferOne('1', 'true')).toBe('string');
    expect(inferOne('1', 'x')).toBe('string');
    expect(inferOne('2024-05-01', '1')).toBe('string');
    expect(inferOne('507f1f77bcf86cd799439011', '1')).toBe('string');
  });

  it('keeps codes as text, so that no digit changes', () => {
    expect(inferOne('007')).toBe('string');
    expect(inferOne('012345')).toBe('string');
    expect(inferOne('00.5')).toBe('string');
    expect(inferOne('+1')).toBe('string');
    expect(inferOne('1.')).toBe('string');
    expect(inferOne('.5')).toBe('string');
    expect(inferOne('9223372036854775808')).toBe('string');
    expect(inferOne('-9223372036854775809')).toBe('string');
    expect(inferOne('100000000000000000000')).toBe('string');
    expect(inferOne('123456789012345678901234')).toBe('string');
  });

  it('never chooses a double that would change what is written', () => {
    expect(inferOne('0.1234567890123456789012')).toBe('string');
    expect(inferOne('1e400')).toBe('string');
    expect(inferOne('1e-400')).toBe('string');
    expect(inferOne('9007199254740993', '1.5')).toBe('string');
    // These need every digit they have, and a double keeps them.
    expect(inferOne('0.30000000000000004')).toBe('double');
    expect(inferOne('19.990')).toBe('double');
    expect(inferOne('-0')).toBe('double');
    expect(inferOne('9007199254740992', '1.5')).toBe('double');
  });

  it('wants dates to be real dates that say their zone', () => {
    expect(inferOne('2024-02-30')).toBe('string');
    expect(inferOne('2024-13-01')).toBe('string');
    expect(inferOne('2024-05-01T10:30:00')).toBe('string');
    expect(inferOne('2024-05-01 10:30:00Z')).toBe('string');
    expect(inferOne('2024-05-01T10:30:00.2505Z')).toBe('string');
    expect(inferOne('01/05/2024')).toBe('string');
  });

  it('does not read other hex as an ObjectId', () => {
    expect(inferOne('507F1F77BCF86CD799439011')).toBe('string');
    expect(inferOne('507f1f77bcf86cd79943901')).toBe('string');
  });

  it('learns nothing from empty and null cells', () => {
    expect(inferOne('', '1', 'null', '2')).toBe('int32');
    expect(inferOne('', 'null')).toBe('string');
    expect(inferOne('')).toBe('string');
  });

  it('keeps columns apart', () => {
    expect(inferred(['1'], ['x'], ['true'])).toEqual(['int32', 'string', 'boolean']);
  });

  it('does not spend seconds on a very long cell', () => {
    const digits = '9'.repeat(16_000_000);
    const started = Date.now();
    expect(readCsvCell(digits, 'int64', options)).toBe(DOES_NOT_FIT);
    // BigInt alone would take over a second here.
    expect(Date.now() - started).toBeLessThan(200);
    expect(inferOne(digits)).toBe('string');
    expect(readCsvCell(digits, 'double', options)).toBe(DOES_NOT_FIT);
  });

  it('asks for a sample of 1,000 rows', () => {
    expect(CSV_INFERENCE_ROWS).toBe(1000);
  });
});

describe('readCsvCell', () => {
  const read = (cell: string, type: CsvValueType) => readCsvCell(cell, type, options);
  const types: CsvValueType[] = [
    'string',
    'boolean',
    'int32',
    'int64',
    'double',
    'decimal128',
    'objectId',
    'date',
    'json',
  ];

  it('reads an empty cell as a missing field, in every type', () => {
    for (const type of types) expect(read('', type)).toBeUndefined();
  });

  it('reads null as null, except in text', () => {
    for (const type of types.filter((type) => type !== 'string')) {
      expect(read('null', type)).toEqual({ type: 'null' });
    }
    expect(read('null', 'string')).toEqual({ type: 'string', value: 'null' });
  });

  it('reads every value inference would choose', () => {
    const samples: [string, CsvValueType][] = [
      ['True', 'boolean'],
      ['2147483647', 'int32'],
      ['9223372036854775807', 'int64'],
      ['0.30000000000000004', 'double'],
      ['507f1f77bcf86cd799439011', 'objectId'],
      ['2024-05-01T10:30:00.250Z', 'date'],
    ];
    for (const [cell, type] of samples) {
      expect(inferOne(cell)).toBe(type);
      const value = read(cell, type);
      expect(value).toMatchObject({ type });
    }
  });

  it('reads numbers exactly', () => {
    expect(read('9223372036854775807', 'int64')).toEqual({
      type: 'int64',
      value: '9223372036854775807',
    });
    expect(read('1.5', 'double')).toEqual({ type: 'double', value: '1.5' });
    expect(read('-0', 'double')).toEqual({ type: 'double', value: '-0.0' });
    expect(read('12.50', 'decimal128')).toEqual({ type: 'decimal128', value: '12.50' });
  });

  it('takes what a person chose by hand, where the digits allow it', () => {
    expect(read('007', 'int32')).toEqual({ type: 'int32', value: '7' });
    expect(read('+7', 'int64')).toEqual({ type: 'int64', value: '7' });
    expect(read('.5', 'double')).toEqual({ type: 'double', value: '0.5' });
    expect(read('5.', 'double')).toEqual({ type: 'double', value: '5.0' });
    expect(read('507F1F77BCF86CD799439011', 'objectId')).toEqual({
      type: 'objectId',
      hex: '507f1f77bcf86cd799439011',
    });
    expect(read('2024-05-01 10:30:00', 'date')).toEqual({ type: 'date', ms: '1714559400000' });
  });

  it('reads what a CSV export writes for special doubles and far dates', () => {
    expect(read('NaN', 'double')).toEqual({ type: 'double', value: 'NaN' });
    expect(read('-Infinity', 'double')).toEqual({ type: 'double', value: '-Infinity' });
    expect(read('9007199254740993 ms', 'date')).toEqual({ type: 'date', ms: '9007199254740993' });
  });

  it('refuses what does not fit, rather than changing it', () => {
    const refused: [string, CsvValueType][] = [
      ['yes', 'boolean'],
      ['1.5', 'int32'],
      ['2147483648', 'int32'],
      ['9223372036854775808', 'int64'],
      ['1,5', 'double'],
      ['1e400', 'double'],
      ['1e-400', 'double'],
      ['nan', 'double'],
      ['12345678901234567890123456789012345', 'decimal128'],
      ['abc', 'objectId'],
      ['2024-02-30', 'date'],
      ['9223372036854775808 ms', 'date'],
      ['{a:1}', 'json'],
      ['[1,]', 'json'],
    ];
    for (const [cell, type] of refused) expect(read(cell, type)).toBe(DOES_NOT_FIT);
  });

  it('reads a JSON value by the file rules', () => {
    expect(read('[1,{"a":{"$oid":"507f1f77bcf86cd799439011"}}]', 'json')).toMatchObject({
      type: 'array',
    });
    expect(read('{"a":1}', 'json')).toMatchObject({ type: 'document' });
    expect(read('"text"', 'json')).toEqual({ type: 'string', value: 'text' });
    expect(parseJsonFileValue('1 2')).toMatchObject({ ok: false });
  });

  describe('for a Burrowly export', () => {
    const own = { ownExport: true };

    it('takes off the apostrophe that protected a formula', () => {
      for (const text of ['=1+1', '+1', '-1', '@x', '\tx', '\rx']) {
        expect(readCsvCell(`'${text}`, 'string', own)).toEqual({ type: 'string', value: text });
      }
    });

    it('leaves other apostrophes, and every apostrophe otherwise', () => {
      expect(readCsvCell("'tis", 'string', own)).toEqual({ type: 'string', value: "'tis" });
      expect(read("'=1", 'string')).toEqual({ type: 'string', value: "'=1" });
    });

    it('reads null as null in text too', () => {
      expect(readCsvCell('null', 'string', own)).toEqual({ type: 'null' });
    });

    it('keeps protected numbers as the text they were', () => {
      expect(inferOne("'-5", "'+7")).toBe('string');
      expect(readCsvCell("'-5", 'string', own)).toEqual({ type: 'string', value: '-5' });
    });
  });
});

describe('CsvRowMapper', () => {
  const row = (...cell: string[]): CsvRow => ({ cells: cell, document: 7, line: 9 });
  const text = (document: BsonDocument | undefined) =>
    document && toExtendedJsonText(document, 'canonical');

  it('builds documents in the order of the mapping, nesting dotted names', () => {
    const mapper = new CsvRowMapper(
      [
        { column: 2, target: 'address.city', type: 'string' },
        { column: 0, target: '_id', type: 'int32' },
        { column: 1, target: 'address.zip', type: 'string' },
      ],
      3,
      false,
    );
    expect(text(mapper.read(row('1', '007', 'Pune')))).toBe(
      '{"address":{"city":"Pune","zip":"007"},"_id":{"$numberInt":"1"}}',
    );
  });

  it('skips columns the mapping leaves out', () => {
    const mapper = new CsvRowMapper([{ column: 1, target: 'b', type: 'string' }], 2, false);
    expect(text(mapper.read(row('secret', 'x')))).toBe('{"b":"x"}');
  });

  it('leaves out empty cells, and nesting with nothing in it', () => {
    const mapper = new CsvRowMapper(
      [
        { column: 0, target: 'a', type: 'string' },
        { column: 1, target: 'b.c', type: 'string' },
      ],
      2,
      false,
    );
    expect(text(mapper.read(row('x', '')))).toBe('{"a":"x"}');
    expect(mapper.read(row('', ''))).toBeUndefined();
  });

  it('treats names like __proto__ as names', () => {
    const mapper = new CsvRowMapper(
      [{ column: 0, target: '__proto__.polluted', type: 'string' }],
      1,
      false,
    );
    expect(text(mapper.read(row('x')))).toBe('{"__proto__":{"polluted":"x"}}');
    expect(({} as { polluted?: string }).polluted).toBeUndefined();
  });

  it('faults one row at a time, with its position and no contents', () => {
    const mapper = new CsvRowMapper([{ column: 1, target: 'n', type: 'int32' }], 2, false);
    const misfit = failure(() => mapper.read(row('a', 'secret')));
    expect(misfit.code).toBe('valueDoesNotFit');
    expect(misfit.position).toEqual({ document: 7, line: 9, column: 2 });
    expect(JSON.stringify(misfit) + misfit.message).not.toContain('secret');

    const short = failure(() => mapper.read(row('a')));
    expect(short.code).toBe('wrongColumnCount');
    expect(failure(() => mapper.read(row('a', '1', ''))).code).toBe('wrongColumnCount');

    const quoted = failure(() => mapper.read({ ...row('a', '1'), badQuote: 2 }));
    expect(quoted.code).toBe('badQuote');
    expect(quoted.position.column).toBe(2);

    expect(text(mapper.read(row('a', '1')))).toBe('{"n":{"$numberInt":"1"}}');
  });

  it('refuses a mapping that was never checked', () => {
    const type = 'string';
    expect(
      () =>
        new CsvRowMapper(
          [
            { column: 0, target: 'a', type },
            { column: 1, target: 'a', type },
          ],
          2,
          false,
        ),
    ).toThrow(FieldMappingError);
    expect(() => new CsvRowMapper([{ column: 2, target: 'a', type }], 2, false)).toThrow(
      FieldMappingError,
    );
  });
});

describe('csvFieldNames', () => {
  it('uses the header, trimmed, and numbers what has no name', () => {
    expect(csvFieldNames([' a ', '', 'c'], 3, false)).toEqual(['a', 'field2', 'c']);
    expect(csvFieldNames(undefined, 2, false)).toEqual(['field1', 'field2']);
    expect(csvFieldNames(['a'], 2, false)).toEqual(['a', 'field2']);
  });

  it('undoes formula protection in the header of a Burrowly export', () => {
    expect(csvFieldNames(["'-x"], 1, true)).toEqual(['-x']);
    expect(csvFieldNames(["'-x"], 1, false)).toEqual(["'-x"]);
  });
});
