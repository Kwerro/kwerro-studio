// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { parseCanonical, type BsonDocument, type BsonValue } from '../ejson/value';
import { sameValue } from './diff';
import { parseDocumentText } from './document-text';
import { inlineLiteralText, literalText } from './literal-text';

/** One field of every BSON type, as main sends it (canonical Extended JSON). */
const EVERY_TYPE = JSON.stringify({
  _id: { $oid: '65f0a1b2c3d4e5f6a7b8c9d0' },
  string: 'Ada "Countess" Lovelace\n ',
  int32: { $numberInt: '-42' },
  int64Small: { $numberLong: '5' },
  int64Big: { $numberLong: '9223372036854775807' },
  double: { $numberDouble: '1.5' },
  doubleWhole: { $numberDouble: '5.0' },
  doubleHuge: { $numberDouble: '1e+300' },
  negativeZero: { $numberDouble: '-0.0' },
  nan: { $numberDouble: 'NaN' },
  minusInfinity: { $numberDouble: '-Infinity' },
  decimal: { $numberDecimal: '1.10' },
  date: { $date: { $numberLong: '1700000000123' } },
  farDate: { $date: { $numberLong: '-62198755200000' } },
  outOfRangeDate: { $date: { $numberLong: '9007199254740991' } },
  uuid: { $binary: { base64: 'ASNFZ4mrze/+3LqYdlQyEA==', subType: '04' } },
  bytes: { $binary: { base64: 'AQID', subType: '80' } },
  regex: { $regularExpression: { pattern: '^a[/]b\\/c', options: 'imsx' } },
  slashRegex: { $regularExpression: { pattern: 'a/b', options: '' } },
  timestamp: { $timestamp: { t: 1700000000, i: 7 } },
  minKey: { $minKey: 1 },
  maxKey: { $maxKey: 1 },
  code: { $code: 'function () {}' },
  codeWithScope: { $code: 'x', $scope: { x: { $numberInt: '1' } } },
  symbol: { $symbol: 'sym' },
  dbPointer: { $dbPointer: { $ref: 'a.b', $id: { $oid: '65f0a1b2c3d4e5f6a7b8c9d0' } } },
  undefined: { $undefined: true },
  nothing: null,
  yes: true,
  'with space': 1,
  'dotted.name': 2,
  $dollar: 3,
  '': 4,
  nested: { deep: [{ $numberInt: '1' }, [], {}, { a: { $numberLong: '2' } }] },
});

function keyOrder(value: BsonValue): unknown {
  if (value.type === 'document') return value.fields.map(([key, field]) => [key, keyOrder(field)]);
  if (value.type === 'array') return value.items.map(keyOrder);
  return value.type;
}

function roundTrip(text: string): BsonDocument {
  const parsed = parseDocumentText(text);
  if (!parsed.ok) throw new Error(`${parsed.error.code} at ${parsed.error.offset}`);
  return parsed.value;
}

describe('literalText', () => {
  const original = parseCanonical(EVERY_TYPE);

  it('reads back to the same value, type and field order for every BSON type', () => {
    for (const text of [literalText(original), inlineLiteralText(original)]) {
      const back = roundTrip(text);
      expect(sameValue(back, original)).toBe(true);
      expect(keyOrder(back)).toEqual(keyOrder(original));
    }
  });

  it('writes numbers so their type survives', () => {
    const text = literalText(original);
    expect(text).toContain('int32: -42,');
    expect(text).toContain('int64Small: NumberLong("5"),');
    expect(text).toContain('doubleWhole: 5.0,');
    expect(text).toContain('negativeZero: -0.0,');
    expect(text).toContain('decimal: NumberDecimal("1.10"),');
  });

  it('uses the shell helpers people know', () => {
    const text = literalText(original);
    expect(text).toContain('_id: ObjectId("65f0a1b2c3d4e5f6a7b8c9d0"),');
    expect(text).toContain('date: ISODate("2023-11-14T22:13:20.123Z"),');
    expect(text).toContain('uuid: UUID("01234567-89ab-cdef-fedc-ba9876543210"),');
    expect(text).toContain('bytes: BinData(128, "AQID"),');
    expect(text).toContain('regex: /^a[/]b\\/c/imsx,');
    expect(text).toContain('slashRegex: RegExp("a/b", ""),');
    expect(text).toContain('timestamp: Timestamp({ t: 1700000000, i: 7 }),');
  });

  it('indents nested values and keeps empty ones on one line', () => {
    expect(literalText(parseCanonical('{"a":{"b":[1,{}]},"c":[]}'))).toBe(
      ['{', '  a: {', '    b: [', '      1,', '      {}', '    ]', '  },', '  c: []', '}'].join(
        '\n',
      ),
    );
    expect(inlineLiteralText(parseCanonical('{"a":{"b":[1,{}]},"c":[]}'))).toBe(
      '{ a: { b: [1, {}] }, c: [] }',
    );
  });
});
