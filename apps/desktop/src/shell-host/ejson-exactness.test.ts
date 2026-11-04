// SPDX-License-Identifier: GPL-3.0-or-later

import { randomBytes } from 'node:crypto';
import { BSON } from 'mongodb';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseCanonical } from '@burrowly/core';
import {
  DoubleValue,
  LongDateValue,
  LongValue,
  ObjectIdValue,
  makeUuid,
  setRandomSource,
} from '../../../../packages/shell/src/prelude/bson';
import { fromCanonical, toCanonical } from '../../../../packages/shell/src/prelude/ejson';

/*
 * The shell's own Extended JSON (packages/shell) checked against the driver's
 * `BSON.EJSON`: what the shell writes reads back with every type kept, both
 * through the driver and through the renderer's parser, and what the driver
 * writes reads into the shell and back out unchanged.
 */

const LIMIT = 16 * 1024 * 1024;

/** One field of every BSON type, as canonical Extended JSON (as in packages/core's tests). */
const SAMPLE = {
  _id: { $oid: '64b7f0f0f0f0f0f0f0f0f0f0' },
  int32: { $numberInt: '7' },
  negativeInt: { $numberInt: '-2147483648' },
  int64: { $numberLong: '9007199254740993' },
  smallLong: { $numberLong: '5' },
  double: { $numberDouble: '1.0' },
  fraction: { $numberDouble: '2.5' },
  negativeZero: { $numberDouble: '-0.0' },
  nan: { $numberDouble: 'NaN' },
  infinity: { $numberDouble: '-Infinity' },
  huge: { $numberDouble: '1.5e+300' },
  decimal: { $numberDecimal: '12345678901234567890.123456789' },
  date: { $date: { $numberLong: '1767225600000' } },
  ancient: { $date: { $numberLong: '-10000000000000' } },
  beyond: { $date: { $numberLong: '9000000000000000' } },
  uuid: { $binary: { base64: 'D49qTnscTE6aQ0wubx0rOg==', subType: '04' } },
  binary: { $binary: { base64: 'AQI=', subType: '80' } },
  regex: { $regularExpression: { pattern: '^a.c$', options: 'imsux' } },
  jsRegex: { $regularExpression: { pattern: '^ab+c', options: 'i' } },
  slashRegex: { $regularExpression: { pattern: 'a/b', options: '' } },
  timestamp: { $timestamp: { t: 1700000000, i: 3 } },
  min: { $minKey: 1 },
  max: { $maxKey: 1 },
  code: { $code: 'function () { return 1; }' },
  scoped: { $code: 'x', $scope: { a: { $numberInt: '1' } } },
  symbol: { $symbol: 's' },
  undef: { $undefined: true },
  pointer: { $dbPointer: { $ref: 'db.c', $id: { $oid: '64b7f0f0f0f0f0f0f0f0f0f2' } } },
  ref: { $ref: 'c', $id: { $oid: '64b7f0f0f0f0f0f0f0f0f0f1' }, $db: 'db' },
  nested: { list: [{ $numberInt: '1' }, 'two', null, true, { deep: { $numberLong: '3' } }] },
  empty: {},
  none: [],
  text: 'naïve ☕ "quoted" \\ \n',
  ['__proto__']: { $numberInt: '1' },
  ['$notAWrapper']: { a: { $numberInt: '1' } },
};
const SAMPLE_TEXT = JSON.stringify(SAMPLE);

beforeAll(() => {
  setRandomSource((count) => randomBytes(count).toString('hex'));
});

describe('the shell’s canonical Extended JSON', () => {
  it('reads every BSON type and writes it back unchanged', () => {
    expect(toCanonical(fromCanonical(SAMPLE_TEXT), LIMIT)).toBe(SAMPLE_TEXT);
  });

  it('keeps a __proto__ field a field', () => {
    const value = fromCanonical('{"__proto__":{"$numberInt":"1"},"a":"b"}') as Record<
      string,
      unknown
    >;
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
    expect(Object.keys(value)).toEqual(['__proto__', 'a']);
  });

  it('reads values as shell values that keep their type', () => {
    const value = fromCanonical(SAMPLE_TEXT) as Record<string, unknown>;
    expect(value['int32']).toBe(7);
    expect(value['double']).toBeInstanceOf(DoubleValue);
    expect(value['fraction']).toBe(2.5);
    expect(Object.is(value['negativeZero'], -0)).toBe(true);
    expect(value['int64']).toBeInstanceOf(LongValue);
    expect(value['date']).toEqual(new Date(1767225600000));
    expect(value['beyond']).toBeInstanceOf(LongDateValue);
    expect(value['jsRegex']).toEqual(/^ab+c/i);
    // `x` and `l` options, or a pattern JavaScript would rewrite ("a\/b"), stay BSONRegExp.
    expect(value['regex']).not.toBeInstanceOf(RegExp);
    expect(value['slashRegex']).not.toBeInstanceOf(RegExp);
  });

  it('reads what the driver writes, and writes what the driver reads, with every type kept', () => {
    const driverValue = BSON.EJSON.parse(SAMPLE_TEXT, { relaxed: false }) as Record<
      string,
      unknown
    >;
    // The driver drops `undefined`, turns a DBPointer into a DBRef, and cannot hold a
    // date beyond JavaScript's range (the shell keeps it as LongDate); compare the rest.
    delete driverValue['undef'];
    delete driverValue['pointer'];
    delete driverValue['beyond'];
    const driverText = BSON.EJSON.stringify(driverValue, { relaxed: false });

    const ours = fromCanonical(driverText);
    const ourText = toCanonical(ours, LIMIT);
    expect(JSON.parse(ourText)).toEqual(JSON.parse(driverText));

    // The same BSON bytes, so every type and value is the same.
    const reread = BSON.EJSON.parse(ourText, { relaxed: false }) as BSON.Document;
    expect(Buffer.from(BSON.serialize(reread))).toEqual(Buffer.from(BSON.serialize(driverValue)));
  });

  it('writes values made in the shell as the driver writes them', () => {
    const id = new ObjectIdValue();
    const uuid = makeUuid();
    const value = {
      id,
      uuid,
      whole: 3,
      double: new DoubleValue(3),
      big: 2n ** 62n,
      long: new LongValue('-9223372036854775808'),
      at: new Date(Date.UTC(2026, 10, 3)),
      pattern: /a.b/gims,
    };
    const ourText = toCanonical(value, LIMIT);
    const driverText = BSON.EJSON.stringify(
      {
        id: new BSON.ObjectId(id.toHexString()),
        uuid: new BSON.Binary(Buffer.from(uuid.hex(), 'hex'), 4),
        whole: 3,
        double: new BSON.Double(3),
        big: BSON.Long.fromBigInt(2n ** 62n),
        long: BSON.Long.fromString('-9223372036854775808'),
        at: new Date(Date.UTC(2026, 10, 3)),
        pattern: new BSON.BSONRegExp('a.b', 'ims'),
      },
      { relaxed: false },
    );
    expect(JSON.parse(ourText)).toEqual(JSON.parse(driverText));
  });

  it('writes Extended JSON the renderer’s parser reads', () => {
    expect(() => parseCanonical(toCanonical(fromCanonical(SAMPLE_TEXT), LIMIT))).not.toThrow();
  });

  it('refuses values that are not data', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    let deep: Record<string, unknown> = {};
    for (let index = 0; index < 101; index += 1) deep = { deep };
    for (const value of [
      () => 1,
      Symbol('s'),
      new Map(),
      cyclic,
      deep,
      new Date(Number.NaN),
      { a: new Set() },
    ]) {
      expect(() => toCanonical(value, LIMIT)).toThrow();
    }
  });

  it('stops at the size limit', () => {
    expect(() => toCanonical({ text: 'x'.repeat(100) }, 50)).toThrow();
  });
});
