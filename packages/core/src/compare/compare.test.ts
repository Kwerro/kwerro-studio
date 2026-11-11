// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { parseCanonical, type BsonDocument, type BsonValue } from '../ejson/value';
import { compareDocuments, DEFAULT_COMPARE_OPTIONS, MAX_FIELD_CHANGES, sameUnder } from './diff';
import { compareNumbers, exactNumber, type BsonNumber } from './numbers';
import { compareBson, compareStrings } from './order';

const v = (canonical: unknown): BsonValue => parseCanonical(JSON.stringify(canonical));
const doc = (canonical: Record<string, unknown>) => v(canonical) as BsonDocument;
const int = (n: number | string) => ({ $numberInt: String(n) });
const long = (n: string) => ({ $numberLong: n });
const dbl = (n: string) => ({ $numberDouble: n });
const dec = (n: string) => ({ $numberDecimal: n });

describe('exact numbers', () => {
  it('compares Int32, Int64, Double and Decimal128 by value', () => {
    const one = [int(1), long('1'), dbl('1.0'), dec('1.00')].map((n) => v(n) as BsonNumber);
    for (const a of one) for (const b of one) expect(compareNumbers(a, b)).toBe(0);
    expect(compareNumbers(v(dbl('0.1')) as BsonNumber, v(dec('0.1')) as BsonNumber)).toBe(1);
    expect(
      compareNumbers(
        v(long('9007199254740993')) as BsonNumber,
        v(dbl('9007199254740992.0')) as BsonNumber,
      ),
    ).toBe(1);
    expect(compareNumbers(v(dbl('-0.0')) as BsonNumber, v(int(0)) as BsonNumber)).toBe(0);
    expect(exactNumber(v(dec('1.5E+3')) as BsonNumber)).toEqual({
      kind: 'finite',
      num: 15000n / 10n,
      den: 1n,
    });
  });

  it('puts NaN below -Infinity, and Infinity above every finite number', () => {
    const ordered = [
      dbl('NaN'),
      dec('-Infinity'),
      dbl('-1.0e+308'),
      long('-9223372036854775808'),
      int(0),
      dec('1E+6144'),
      dbl('Infinity'),
    ];
    for (let i = 1; i < ordered.length; i += 1) {
      expect(compareNumbers(v(ordered[i - 1]) as BsonNumber, v(ordered[i]) as BsonNumber)).toBe(-1);
    }
    expect(compareNumbers(v(dbl('NaN')) as BsonNumber, v(dec('NaN')) as BsonNumber)).toBe(0);
  });
});

describe('compareBson', () => {
  it('orders types as the server does', () => {
    const ordered: unknown[] = [
      { $minKey: 1 },
      null,
      int(5),
      'a',
      { a: int(1) },
      [int(1)],
      { $binary: { base64: 'AA==', subType: '00' } },
      { $oid: '000000000000000000000001' },
      false,
      { $date: { $numberLong: '0' } },
      { $timestamp: { t: 1, i: 1 } },
      { $regularExpression: { pattern: 'a', options: '' } },
      { $maxKey: 1 },
    ];
    for (let i = 1; i < ordered.length; i += 1) {
      expect(compareBson(v(ordered[i - 1]), v(ordered[i])), JSON.stringify(ordered[i])).toBe(-1);
      expect(compareBson(v(ordered[i]), v(ordered[i - 1]))).toBe(1);
    }
  });

  it('orders strings by code point (UTF-8 bytes), not by UTF-16 units', () => {
    expect(compareStrings('a', 'b')).toBe(-1);
    expect(compareStrings('B', 'a')).toBe(-1);
    expect(compareStrings('ab', 'a')).toBe(1);
    // U+FF5E sorts before U+1F600 in UTF-8; JavaScript's < says otherwise.
    expect('\u{1F600}' < '～').toBe(true);
    expect(compareStrings('～', '\u{1F600}')).toBe(-1);
    expect(compareBson(v('x'), v({ $symbol: 'x' }))).toBe(0);
  });

  it('orders binary by length, then subtype, then bytes; dates as signed 64-bit', () => {
    const bin = (base64: string, subType: string) => v({ $binary: { base64, subType } });
    expect(compareBson(bin('AAAA', '00'), bin('AA==', '05'))).toBe(1);
    expect(compareBson(bin('AA==', '00'), bin('AA==', '04'))).toBe(-1);
    expect(compareBson(bin('AQ==', '00'), bin('Ag==', '00'))).toBe(-1);
    const date = (ms: string) => v({ $date: { $numberLong: ms } });
    expect(compareBson(date('-1'), date('0'))).toBe(-1);
    expect(compareBson(date('9223372036854775807'), date('-9223372036854775808'))).toBe(1);
  });

  it('orders documents field by field: type, then name, then value', () => {
    expect(compareBson(v({ a: int(1) }), v({ a: 'x' }))).toBe(-1);
    expect(compareBson(v({ a: int(1) }), v({ b: int(0) }))).toBe(-1);
    expect(compareBson(v({ a: int(2) }), v({ a: int(1), b: int(1) }))).toBe(1);
    expect(compareBson(v({ a: int(1) }), v({ a: int(1), b: int(1) }))).toBe(-1);
    expect(compareBson(v({ a: dbl('1.0') }), v({ a: int(1) }))).toBe(0);
    expect(
      compareBson(v({ $oid: 'ABCDEF000000000000000000' }), v({ $oid: 'abcdef000000000000000001' })),
    ).toBe(-1);
  });
});

describe('compareDocuments', () => {
  it('finds nothing in equal documents, whatever their key order by default', () => {
    expect(compareDocuments(doc({ a: int(1), b: 'x' }), doc({ b: 'x', a: int(1) }))).toEqual({
      changes: [],
      more: 0,
    });
    expect(sameUnder(v(dbl('NaN')), v(dbl('NaN')), DEFAULT_COMPARE_OPTIONS)).toBe(true);
  });

  it('reports the order when key order counts, and nothing else changed', () => {
    const options = { ...DEFAULT_COMPARE_OPTIONS, keyOrder: true };
    expect(
      compareDocuments(doc({ a: int(1), b: 'x' }), doc({ b: 'x', a: int(1) }), options).changes,
    ).toEqual([{ path: [], change: 'order' }]);
  });

  it('reports added, removed, changed and type changes by path, arrays by position', () => {
    const left = doc({
      _id: int(1),
      name: 'Ann',
      age: int(30),
      tags: ['a', 'b'],
      nested: { x: int(1), gone: true },
    });
    const right = doc({
      _id: int(1),
      name: 'Anne',
      age: long('30'),
      tags: ['a'],
      nested: { x: 'one', y: null },
      extra: int(1),
    });
    expect(compareDocuments(left, right).changes).toEqual([
      { path: ['name'], change: 'changed' },
      { path: ['age'], change: 'typeOnly' },
      { path: ['tags', '1'], change: 'removed' },
      { path: ['nested', 'x'], change: 'type' },
      { path: ['nested', 'gone'], change: 'removed' },
      { path: ['nested', 'y'], change: 'added' },
      { path: ['extra'], change: 'added' },
    ]);
  });

  it('sees 1 and 1.0 as the same when number types do not count', () => {
    const options = { ...DEFAULT_COMPARE_OPTIONS, numberTypes: false };
    expect(compareDocuments(doc({ n: int(1) }), doc({ n: dbl('1.0') }), options).changes).toEqual(
      [],
    );
    expect(compareDocuments(doc({ n: int(1) }), doc({ n: dbl('1.5') }), options).changes).toEqual([
      { path: ['n'], change: 'type' },
    ]);
  });

  it('compares dates, binary, regex flags and timestamps exactly', () => {
    expect(
      compareDocuments(
        doc({ d: { $date: { $numberLong: '1' } } }),
        doc({ d: { $date: { $numberLong: '2' } } }),
      ).changes,
    ).toEqual([{ path: ['d'], change: 'changed' }]);
    expect(
      compareDocuments(
        doc({ b: { $binary: { base64: 'AA==', subType: '00' } } }),
        doc({ b: { $binary: { base64: 'AA==', subType: '04' } } }),
      ).changes,
    ).toHaveLength(1);
    expect(
      compareDocuments(
        doc({ r: { $regularExpression: { pattern: 'a', options: 'im' } } }),
        doc({ r: { $regularExpression: { pattern: 'a', options: 'mi' } } }),
      ).changes,
    ).toEqual([]);
    expect(
      compareDocuments(
        doc({ t: { $timestamp: { t: 1, i: 2 } } }),
        doc({ t: { $timestamp: { t: 1, i: 3 } } }),
      ).changes,
    ).toHaveLength(1);
  });

  it(`lists at most ${MAX_FIELD_CHANGES} changes and counts the rest`, () => {
    const left: Record<string, unknown> = {};
    const right: Record<string, unknown> = {};
    for (let i = 0; i < MAX_FIELD_CHANGES + 7; i += 1) {
      left[`f${i}`] = int(i);
      right[`f${i}`] = int(i + 1);
    }
    const result = compareDocuments(doc(left), doc(right));
    expect(result.changes).toHaveLength(MAX_FIELD_CHANGES);
    expect(result.more).toBe(7);
  });
});

describe('compareBson as an order', () => {
  // A small seeded generator, so a failure repeats.
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)] as T;
  const value = (depth = 0): unknown =>
    pick([
      () => int(Math.floor(random() * 5) - 2),
      () => long(String(Math.floor(random() * 5) - 2)),
      () => dbl(pick(['0.5', '-1.0', '2.0', 'NaN', 'Infinity'])),
      () => dec(pick(['0.50', '1', '-2E+0'])),
      () => pick(['', 'a', 'ab', 'b', '\u{1F600}', '～']),
      () => ({ $oid: pick(['000000000000000000000001', 'ffffffffffffffffffffffff']) }),
      () => pick([true, false, null]),
      () => ({ $date: { $numberLong: pick(['-5', '0', '5']) } }),
      () => (depth < 2 ? { [pick(['a', 'b'])]: value(depth + 1) } : 'leaf'),
      () => (depth < 2 ? [value(depth + 1)] : 'leaf'),
    ])();

  it('is antisymmetric and gives one consistent sort', () => {
    const values = Array.from({ length: 300 }, () => v(value()));
    for (let i = 0; i < values.length; i += 1) {
      const a = values[i] as BsonValue;
      const b = values[(i * 7 + 3) % values.length] as BsonValue;
      expect(compareBson(a, b)).toBe(-compareBson(b, a) || 0);
    }
    const sorted = [...values].sort(compareBson);
    for (let i = 1; i < sorted.length; i += 1) {
      for (let j = Math.max(0, i - 20); j < i; j += 1) {
        expect(compareBson(sorted[j] as BsonValue, sorted[i] as BsonValue)).toBeLessThanOrEqual(0);
      }
    }
  });
});
