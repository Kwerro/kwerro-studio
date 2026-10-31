// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, Decimal128, Double, Int32, Long, type ObjectId } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { parseQueryDocument, type BsonDocument } from '@burrowly/core';
import { QueryValueError, toDriverDocument } from './to-driver';

function parsed(text: string): BsonDocument {
  const result = parseQueryDocument(text);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe('toDriverDocument', () => {
  it('builds the bson class for each number type', () => {
    const document = toDriverDocument(
      parsed('{ a: 1, b: NumberLong("9007199254740993"), c: 1.0, d: NumberDecimal("1.10") }'),
    );
    expect(document['a']).toBeInstanceOf(Int32);
    expect(document['b']).toBeInstanceOf(Long);
    expect(String(document['b'])).toBe('9007199254740993');
    expect(document['c']).toBeInstanceOf(Double);
    expect(document['d']).toBeInstanceOf(Decimal128);
    expect(String(document['d'])).toBe('1.10');
  });

  it('serializes to the same canonical Extended JSON it was parsed from', () => {
    const canonical = {
      _id: { $oid: '64b7f0f0f0f0f0f0f0f0f0f0' },
      int32: { $numberInt: '7' },
      int64: { $numberLong: '-9223372036854775808' },
      double: { $numberDouble: '-0.0' },
      decimal: { $numberDecimal: '1.10' },
      date: { $date: { $numberLong: '-62135596800000' } },
      binary: { $binary: { base64: 'AQI=', subType: '80' } },
      regex: { $regularExpression: { pattern: '^a', options: 'im' } },
      timestamp: { $timestamp: { t: 4294967295, i: 3 } },
      min: { $minKey: 1 },
      code: { $code: 'x', $scope: { a: { $numberInt: '1' } } },
      symbol: { $symbol: 's' },
      list: [{ $numberInt: '1' }, 'two', null, true],
    };
    const text = JSON.stringify(canonical);
    const bytes = BSON.serialize(toDriverDocument(parsed(text)));
    const back = BSON.deserialize(bytes, { promoteValues: false, bsonRegExp: true });
    expect(JSON.parse(BSON.EJSON.stringify(back, { relaxed: false }))).toEqual(canonical);
  });

  it('keeps the order of integer-like keys in nested documents', () => {
    const document = toDriverDocument(parsed('{ size: { w: 3, "2": 1 }, "1": true }'));
    expect(document['size']).toBeInstanceOf(Map);
    // JavaScript would list "2" first when reading it back; on the wire w stays first.
    const bytes = Buffer.from(BSON.serialize(document));
    expect(bytes.indexOf('w\0')).toBeLessThan(bytes.indexOf('2\0', bytes.indexOf('size')));
  });

  it('defines __proto__ as an ordinary field', () => {
    const document = toDriverDocument(parsed('{ "__proto__": { a: 1 } }'));
    expect(Object.getPrototypeOf(document)).toBe(Object.prototype);
    expect(Object.keys(document)).toEqual(['__proto__']);
    expect(Object.keys(BSON.deserialize(BSON.serialize(document)))).toEqual(['__proto__']);
  });

  it('refuses values the driver cannot build', () => {
    expect(() => toDriverDocument(parsed('{ a: NumberDecimal("1E+6145") }'))).toThrow(
      QueryValueError,
    );
    expect(() =>
      toDriverDocument(parsed('{ a: { $date: { $numberLong: "9000000000000000" } } }')),
    ).toThrow(QueryValueError);
    expect(() =>
      toDriverDocument(
        parsed('{ a: { $dbPointer: { $ref: "c", $id: ObjectId("64b7f0f0f0f0f0f0f0f0f0f1") } } }'),
      ),
    ).toThrow(QueryValueError);
  });

  it('accepts ObjectIds in any letter case', () => {
    const document = toDriverDocument(parsed('{ _id: ObjectId("64B7F0F0F0F0F0F0F0F0F0F0") }'));
    expect((document['_id'] as ObjectId).toHexString()).toBe('64b7f0f0f0f0f0f0f0f0f0f0');
  });
});
