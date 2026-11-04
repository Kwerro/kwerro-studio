// SPDX-License-Identifier: GPL-3.0-or-later

import {
  Binary,
  BSON,
  BSONRegExp,
  Decimal128,
  Double,
  Int32,
  Long,
  MinKey,
  ObjectId,
  Timestamp,
} from 'mongodb';
import { describe, expect, it } from 'vitest';
import { decodeBsonDocument, type BsonValue } from '@burrowly/core';
import { csvCell, csvField, flattenDocument, protectFormula } from './export-format';

const decoded = (document: BSON.Document) => decodeBsonDocument(BSON.serialize(document));
const value = (item: unknown): BsonValue => decoded({ item }).fields[0]![1];

describe('protectFormula', () => {
  it.each(['=SUM(A1:A2)', '+1', '-1+2', '@cmd', '\tx', '\rx'])(
    'prefixes %j with an apostrophe',
    (text) => expect(protectFormula(text)).toBe(`'${text}`),
  );

  it.each(['plain', '', ' =not first', "'quoted"])('leaves %j alone', (text) =>
    expect(protectFormula(text)).toBe(text),
  );
});

describe('csvField', () => {
  it('quotes only when needed, doubling quotes', () => {
    expect(csvField('plain')).toBe('plain');
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('two\nlines')).toBe('"two\nlines"');
    expect(csvField('cr\r')).toBe('"cr\r"');
  });
});

describe('csvCell', () => {
  const id = new ObjectId('64b7f0c2a1b2c3d4e5f60718');
  it.each<[string, unknown, string]>([
    ['a string', 'naïve ☕', 'naïve ☕'],
    ['null', null, 'null'],
    ['a boolean', false, 'false'],
    ['an Int32', new Int32(-7), '-7'],
    ['a Double', new Double(1.5), '1.5'],
    ['NaN', new Double(NaN), 'NaN'],
    ['an Int64 beyond 2^53', Long.fromString('9007199254740993'), '9007199254740993'],
    ['a Decimal128', Decimal128.fromString('12345678901234567890.1'), '12345678901234567890.1'],
    ['a date', new Date('1901-12-13T20:45:52.000Z'), '1901-12-13T20:45:52.000Z'],
    ['an ObjectId', id, '64b7f0c2a1b2c3d4e5f60718'],
    ['an array', [new Int32(1), 'two', { x: true }], '[1,"two",{"x":true}]'],
    ['a regex', new BSONRegExp('^a', 'i'), '{"$regularExpression":{"pattern":"^a","options":"i"}}'],
    ['a timestamp', new Timestamp({ t: 1, i: 2 }), '{"$timestamp":{"t":1,"i":2}}'],
    ['binary', new Binary(Buffer.from([1, 2]), 0), '{"$binary":{"base64":"AQI=","subType":"00"}}'],
    ['MinKey', new MinKey(), '{"$minKey":1}'],
  ])('writes %s', (_label, item, cell) => {
    expect(csvCell(value(item), false)).toBe(cell);
  });

  it('writes the deprecated undefined as an empty cell', () => {
    expect(csvCell({ type: 'undefined' }, false)).toBe('');
  });

  it('protects text from formulas, but not numbers', () => {
    expect(csvCell(value('=1+1'), true)).toBe("'=1+1");
    expect(csvCell(value('=1+1'), false)).toBe('=1+1');
    expect(csvCell(value(new Int32(-5)), true)).toBe('-5');
    expect(csvCell(value(['=x']), true)).toBe('["=x"]');
  });
});

describe('flattenDocument', () => {
  it('writes nested documents as dotted paths, in field order', () => {
    const cells = flattenDocument(
      decoded({
        _id: new Int32(1),
        name: 'A',
        address: { city: 'Paris', geo: { lat: new Double(1) } },
        empty: {},
      }),
      false,
    );
    expect([...cells]).toEqual([
      ['_id', '1'],
      ['name', 'A'],
      ['address.city', 'Paris'],
      ['address.geo.lat', '1'],
      ['empty', '{}'],
    ]);
  });
});
