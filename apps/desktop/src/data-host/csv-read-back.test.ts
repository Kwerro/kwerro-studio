// SPDX-License-Identifier: GPL-3.0-or-later

import {
  CsvRowMapper,
  CsvRowReader,
  CsvTypeInference,
  csvFieldNames,
  detectCsvDelimiter,
  parseJsonFileDocument,
  toExtendedJsonText,
  type BsonDocument,
  type CsvRow,
  type CsvValueType,
} from '@burrowly/core';
import { describe, expect, it } from 'vitest';
import { csvField, flattenDocument, protectFormula } from './export-format';

function documentOf(text: string): BsonDocument {
  const parsed = parseJsonFileDocument(text);
  if (!parsed.ok) throw new Error(parsed.error.code);
  return parsed.value;
}

/** A CSV file as the exporter writes one: header, then CRLF rows, cells by field path. */
function exported(documents: BsonDocument[], formulaProtection = true): string {
  const rows = documents.map((document) => flattenDocument(document, formulaProtection));
  const names = [...new Set(rows.flatMap((row) => [...row.keys()]))];
  const header = names.map((name) => csvField(formulaProtection ? protectFormula(name) : name));
  const lines = rows.map((row) => names.map((name) => csvField(row.get(name) ?? '')).join(','));
  return [header.join(','), ...lines].map((line) => `${line}\r\n`).join('');
}

interface ReadBackOptions {
  ownExport?: boolean;
  types?: Record<string, CsvValueType>;
}

function readBack(file: string, { ownExport = true, types = {} }: ReadBackOptions = {}): string[] {
  const reader = new CsvRowReader(detectCsvDelimiter(file), { header: true });
  const rows: CsvRow[] = [...reader.push(new TextEncoder().encode(file)), ...reader.finish()];
  const width = reader.header?.length ?? 0;
  const inference = new CsvTypeInference(width);
  for (const row of rows) inference.add(row.cells);
  const inferred = inference.result();
  const names = csvFieldNames(reader.header, width, ownExport);
  const mapper = new CsvRowMapper(
    names.map((target, column) => ({
      column,
      target,
      type: types[target] ?? inferred[column] ?? 'string',
    })),
    width,
    ownExport,
  );
  return rows.flatMap((row) => {
    const document = mapper.read(row);
    return document ? [toExtendedJsonText(document, 'extended')] : [];
  });
}

describe('reading back a CSV export', () => {
  it('restores values, nesting and field order', () => {
    const documents = [
      '{"_id":{"$oid":"507f1f77bcf86cd799439011"},"n":1,"big":{"$numberLong":"9007199254740993"},"at":{"$date":"2024-05-01T10:30:00.250Z"},"ok":true,"name":"plain, \\"quoted\\"\\r\\nand long","address":{"city":"Pune","zip":"007"}}',
      '{"_id":{"$oid":"507f1f77bcf86cd799439012"},"n":2,"big":{"$numberLong":"1"},"at":{"$date":{"$numberLong":"-1"}},"ok":false,"name":"é😀","address":{"city":"Goa","zip":"010"}}',
    ].map(documentOf);
    expect(readBack(exported(documents))).toEqual([
      '{"_id":{"$oid":"507f1f77bcf86cd799439011"},"n":1,"big":{"$numberLong":"9007199254740993"},"at":{"$date":"2024-05-01T10:30:00.250Z"},"ok":true,"name":"plain, \\"quoted\\"\\r\\nand long","address":{"city":"Pune","zip":"007"}}',
      '{"_id":{"$oid":"507f1f77bcf86cd799439012"},"n":2,"big":{"$numberLong":"1"},"at":{"$date":{"$numberLong":"-1"}},"ok":false,"name":"é😀","address":{"city":"Goa","zip":"010"}}',
    ]);
  });

  it('restores text that formula protection changed, in cells and the header', () => {
    const documents = [documentOf('{"-x":"=SUM(A1)","n":"-5","at":"@home"}')];
    expect(readBack(exported(documents))).toEqual(['{"-x":"=SUM(A1)","n":"-5","at":"@home"}']);
  });

  it('shows the apostrophes when the file is not read as an export', () => {
    const documents = [documentOf('{"a":"=SUM(A1)"}')];
    expect(readBack(exported(documents), { ownExport: false })).toEqual(['{"a":"\'=SUM(A1)"}']);
  });

  it('restores null, and missing fields stay missing', () => {
    const documents = ['{"a":null,"b":"x"}', '{"a":"text","b":null}', '{"b":"y"}'].map(documentOf);
    expect(readBack(exported(documents))).toEqual([
      '{"a":null,"b":"x"}',
      '{"a":"text","b":null}',
      '{"b":"y"}',
    ]);
  });

  it('restores arrays and other JSON cells when the column is set to JSON', () => {
    const documents = [
      documentOf(
        '{"tags":["a",1,{"b":true}],"empty":{},"re":{"$regularExpression":{"pattern":"x","options":"i"}}}',
      ),
    ];
    const types: Record<string, CsvValueType> = { tags: 'json', empty: 'json', re: 'json' };
    expect(readBack(exported(documents), { types })).toEqual([
      '{"tags":["a",1,{"b":true}],"empty":{},"re":{"$regularExpression":{"pattern":"x","options":"i"}}}',
    ]);
  });

  it('restores doubles and dates that plain text cannot infer, when typed by hand', () => {
    const documents = [
      documentOf(
        '{"d":{"$numberDouble":"NaN"},"at":{"$date":{"$numberLong":"9007199254740993000"}}}',
      ),
    ];
    const types: Record<string, CsvValueType> = { d: 'double', at: 'date' };
    expect(readBack(exported(documents), { types })).toEqual([
      '{"d":{"$numberDouble":"NaN"},"at":{"$date":{"$numberLong":"9007199254740993000"}}}',
    ]);
  });

  it('loses what the format cannot hold, as the dialog says', () => {
    const documents = [documentOf('{"whole":{"$numberDouble":"1.0"},"empty":"","a":"x"}')];
    // A whole double reads as an Int32, and empty text as a missing field.
    expect(readBack(exported(documents))).toEqual(['{"whole":1,"a":"x"}']);
  });
});
