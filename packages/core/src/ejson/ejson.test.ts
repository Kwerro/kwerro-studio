// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { base64ToBytes, bytesToBase64 } from './base64';
import { dateText, leafText, uuidText } from './format';
import { linesToText, toJsonLines } from './json-lines';
import { fieldOf, parseCanonical, type BsonValue } from './value';

/** Canonical Extended JSON as the `bson` package writes it, one field per BSON type. */
const SAMPLE = JSON.stringify({
  _id: { $oid: '64b7f0f0f0f0f0f0f0f0f0f0' },
  int32: { $numberInt: '7' },
  int64: { $numberLong: '9007199254740993' },
  smallLong: { $numberLong: '5' },
  double: { $numberDouble: '1.0' },
  negativeZero: { $numberDouble: '-0.0' },
  nan: { $numberDouble: 'NaN' },
  decimal: { $numberDecimal: '12345678901234567890.123456789' },
  date: { $date: { $numberLong: '1767225600000' } },
  ancient: { $date: { $numberLong: '-10000000000000' } },
  beyond: { $date: { $numberLong: '9000000000000000' } },
  uuid: { $binary: { base64: 'D49qTnscTE6aQ0wubx0rOg==', subType: '04' } },
  binary: { $binary: { base64: 'AQI=', subType: '80' } },
  regex: { $regularExpression: { pattern: '^a.c$', options: 'imsux' } },
  timestamp: { $timestamp: { t: 1700000000, i: 3 } },
  min: { $minKey: 1 },
  max: { $maxKey: 1 },
  code: { $code: 'function () { return 1; }' },
  scoped: { $code: 'x', $scope: { a: { $numberInt: '1' } } },
  symbol: { $symbol: 's' },
  undef: { $undefined: true },
  ref: { $ref: 'c', $id: { $oid: '64b7f0f0f0f0f0f0f0f0f0f1' }, $db: 'db' },
  nested: { list: [{ $numberInt: '1' }, 'two', null, true, { deep: { $numberLong: '3' } }] },
  empty: {},
  none: [],
  text: 'naïve ☕',
});

const doc = parseCanonical(SAMPLE);
const field = (name: string): BsonValue => {
  const value = fieldOf(doc, name);
  if (!value) throw new Error(`missing ${name}`);
  return value;
};

describe('parseCanonical', () => {
  it.each([
    ['_id', 'objectId'],
    ['int32', 'int32'],
    ['int64', 'int64'],
    ['double', 'double'],
    ['decimal', 'decimal128'],
    ['date', 'date'],
    ['uuid', 'binary'],
    ['regex', 'regex'],
    ['timestamp', 'timestamp'],
    ['min', 'minKey'],
    ['max', 'maxKey'],
    ['code', 'code'],
    ['scoped', 'code'],
    ['symbol', 'symbol'],
    ['undef', 'undefined'],
    // A DBRef is an ordinary document by convention.
    ['ref', 'document'],
    ['nested', 'document'],
    ['none', 'array'],
    ['text', 'string'],
  ])('reads %s as %s', (name, type) => {
    expect(field(name).type).toBe(type);
  });

  it('keeps numbers as exact text', () => {
    expect(field('int64')).toEqual({ type: 'int64', value: '9007199254740993' });
    expect(field('negativeZero')).toEqual({ type: 'double', value: '-0.0' });
  });

  it('treats objects that only look like wrappers as documents', () => {
    const value = parseCanonical('{"a":{"$oid":"x","other":1},"b":{"$numberInt":7}}');
    expect(fieldOf(value, 'a')?.type).toBe('document');
    expect(fieldOf(value, 'b')?.type).toBe('document');
  });

  it('accepts relaxed dates and $uuid', () => {
    const value = parseCanonical(
      '{"d":{"$date":"2026-01-01T00:00:00Z"},"u":{"$uuid":"0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a"}}',
    );
    expect(fieldOf(value, 'd')).toEqual({ type: 'date', ms: '1767225600000' });
    expect(fieldOf(value, 'u')).toEqual({
      type: 'binary',
      base64: 'D49qTnscTE6aQ0wubx0rOg==',
      subType: '04',
    });
  });
});

describe('leafText', () => {
  it.each([
    ['_id', 'ObjectId("64b7f0f0f0f0f0f0f0f0f0f0")'],
    ['int64', '9007199254740993'],
    ['double', '1.0'],
    ['decimal', '12345678901234567890.123456789'],
    ['date', '2026-01-01T00:00:00.000Z'],
    ['ancient', '1653-02-10T06:13:20.000Z'],
    ['beyond', '9000000000000000 ms'],
    ['uuid', 'UUID("0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a")'],
    ['binary', 'BinData(128, "AQI=")'],
    ['regex', '/^a.c$/imsux'],
    ['timestamp', 'Timestamp({ t: 1700000000, i: 3 })'],
    ['min', 'MinKey()'],
    ['scoped', 'Code("x", …)'],
    ['undef', 'undefined'],
    ['text', 'naïve ☕'],
  ])('shows %s as %s', (name, text) => {
    expect(leafText(field(name))).toBe(text);
  });

  it('formats UUIDs and out-of-range dates', () => {
    expect(uuidText('AQI=')).toBeUndefined();
    expect(dateText('0')).toBe('1970-01-01T00:00:00.000Z');
  });
});

describe('toJsonLines', () => {
  it('reproduces the canonical input exactly', () => {
    const text = linesToText(toJsonLines(doc, 'canonical'));
    expect(JSON.stringify(JSON.parse(text))).toBe(SAMPLE);
  });

  it('keeps type wrappers on one line', () => {
    const [, idLine] = toJsonLines(doc, 'canonical');
    expect(idLine).toEqual({
      depth: 1,
      tokens: [
        { kind: 'key', text: '"_id"' },
        { kind: 'punctuation', text: ': ' },
        { kind: 'punctuation', text: '{ ' },
        { kind: 'key', text: '"$oid"' },
        { kind: 'punctuation', text: ': ' },
        { kind: 'string', text: '"64b7f0f0f0f0f0f0f0f0f0f0"' },
        { kind: 'punctuation', text: ' }' },
        { kind: 'punctuation', text: ',' },
      ],
      path: ['_id'],
    });
  });

  it('names the field or item each line opens and closes, never inside a wrapper', () => {
    const value: BsonValue = {
      type: 'document',
      fields: [
        ['a', { type: 'document', fields: [['b', { type: 'int32', value: '1' }]] }],
        ['list', { type: 'array', items: [{ type: 'string', value: 'x' }] }],
        [
          'code',
          {
            type: 'code',
            code: 'f',
            scope: { type: 'document', fields: [['v', { type: 'int32', value: '2' }]] },
          },
        ],
      ],
    };
    const lines = toJsonLines(value, 'relaxed');
    expect(lines.map((line) => line.path)).toEqual([
      [],
      ['a'],
      ['a', 'b'],
      ['a'],
      ['list'],
      ['list', 0],
      ['list'],
      ['code'],
      undefined, // "$code"
      undefined, // "$scope": {
      undefined, // "v"
      undefined, // }
      ['code'],
      [],
    ]);
  });

  it('relaxes only what plain JSON can carry without loss', () => {
    const relaxed = JSON.parse(linesToText(toJsonLines(doc, 'relaxed'))) as Record<string, unknown>;
    expect(relaxed['int32']).toBe(7);
    expect(relaxed['smallLong']).toBe(5);
    expect(relaxed['double']).toBe(1);
    // Beyond 2^53, NaN, and dates before 1970 keep their wrappers.
    expect(relaxed['int64']).toEqual({ $numberLong: '9007199254740993' });
    expect(relaxed['nan']).toEqual({ $numberDouble: 'NaN' });
    expect(relaxed['date']).toEqual({ $date: '2026-01-01T00:00:00.000Z' });
    expect(relaxed['ancient']).toEqual({ $date: { $numberLong: '-10000000000000' } });
    expect(relaxed['decimal']).toEqual({ $numberDecimal: '12345678901234567890.123456789' });
  });

  it('prints empty containers on one line', () => {
    const lines = toJsonLines(parseCanonical('{"a":{},"b":[]}'), 'canonical');
    expect(linesToText(lines)).toBe('{\n  "a": {},\n  "b": []\n}');
  });
});

describe('base64', () => {
  it.each([
    [[], ''],
    [[0], 'AA=='],
    [[0, 1], 'AAE='],
    [[0, 1, 2], 'AAEC'],
    [[255, 254, 253, 252], '//79/A=='],
  ])('round-trips %j', (bytes, encoded) => {
    expect(bytesToBase64(bytes)).toBe(encoded);
    expect(base64ToBytes(encoded)).toEqual(bytes);
  });
});
