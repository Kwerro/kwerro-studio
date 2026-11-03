// SPDX-License-Identifier: GPL-3.0-or-later

import { beforeAll, describe, expect, it } from 'vitest';
import {
  BinaryValue,
  BSONRegExpValue,
  CodeValue,
  DBRefValue,
  Decimal128Value,
  DoubleValue,
  Int32Value,
  LongDateValue,
  LongValue,
  MaxKeyValue,
  MinKeyValue,
  ObjectIdValue,
  SHOW,
  TimestampValue,
  dateFromMs,
  doubleText,
  isBsonClassValue,
  makeHexData,
  makeIsoDate,
  makeMd5,
  makeUuid,
  setRandomSource,
} from './bson';
import { inspect } from './inspect';

const show = (value: unknown): string => inspect(value, 10_000);

beforeAll(() => {
  let next = 0;
  // Predictable "random" bytes: 00 01 02 …
  setRandomSource((count) =>
    Array.from({ length: count }, () => (next++ % 256).toString(16).padStart(2, '0')).join(''),
  );
});

describe('shell BSON values', () => {
  it('show themselves the way they are typed', () => {
    expect(show(new ObjectIdValue('64B7F0F0F0F0F0F0F0F0F0F0'))).toBe(
      'ObjectId("64b7f0f0f0f0f0f0f0f0f0f0")',
    );
    expect(show(new Int32Value(7))).toBe('NumberInt(7)');
    expect(show(new LongValue('-9223372036854775808'))).toBe('NumberLong("-9223372036854775808")');
    expect(show(new DoubleValue(1))).toBe('Double(1.0)');
    expect(show(new Decimal128Value('1.10'))).toBe('NumberDecimal("1.10")');
    expect(show(makeUuid('0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a'))).toBe(
      'UUID("0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a")',
    );
    expect(show(new BinaryValue(128, 'AQI='))).toBe('BinData(128, "AQI=")');
    expect(show(new TimestampValue({ t: 5, i: 1 }))).toBe('Timestamp({ t: 5, i: 1 })');
    expect(show(new MinKeyValue())).toBe('MinKey()');
    expect(show(new MaxKeyValue())).toBe('MaxKey()');
    expect(show(new CodeValue('x', { a: 1 }))).toBe('Code("x", { a: 1 })');
    expect(show(new DBRefValue('c', new ObjectIdValue('64b7f0f0f0f0f0f0f0f0f0f0'), 'db'))).toBe(
      'DBRef("c", ObjectId("64b7f0f0f0f0f0f0f0f0f0f0"), "db")',
    );
    expect(show(new BSONRegExpValue('a', 'xi'))).toBe('BSONRegExp("a", "ix")');
    expect(show(new LongDateValue('9000000000000000'))).toBe('LongDate("9000000000000000")');
    expect(show(new Date(0))).toBe('ISODate("1970-01-01T00:00:00.000Z")');
  });

  describe('ObjectId', () => {
    it('makes ids from the time, five bytes for this shell and a counter', () => {
      const first = new ObjectIdValue().toHexString();
      const second = new ObjectIdValue().toHexString();
      expect(first.slice(8, 18)).toBe(second.slice(8, 18));
      expect(Number.parseInt(second.slice(18), 16)).toBe(Number.parseInt(first.slice(18), 16) + 1);
      expect(Math.abs(Number.parseInt(first.slice(0, 8), 16) - Date.now() / 1000)).toBeLessThan(5);
    });

    it('reads its time, compares, and makes ids for a time', () => {
      const id = ObjectIdValue.createFromTime(1_700_000_000);
      expect(id.toHexString()).toBe('6553f100' + '0'.repeat(16));
      expect(id.getTimestamp()).toEqual(new Date(1_700_000_000_000));
      expect(id.equals('6553F100' + '0'.repeat(16))).toBe(true);
      expect(id.equals(new ObjectIdValue(id))).toBe(true);
      expect(id.str).toBe(id.toString());
      expect(ObjectIdValue.isValid('zz')).toBe(false);
    });
  });

  it('keep numbers exact', () => {
    expect(new LongValue('9007199254740993').toString()).toBe('9007199254740993');
    expect(new LongValue(2n ** 63n - 1n).toBigInt()).toBe(2n ** 63n - 1n);
    expect(Number(new LongValue(5)) + 1).toBe(6);
    expect(new Int32Value('-12').value).toBe(-12);
    expect(doubleText(1)).toBe('1.0');
    expect(doubleText(-0)).toBe('-0.0');
    expect(doubleText(1e21)).toBe('1e+21');
    expect(doubleText(Number.NaN)).toBe('NaN');
  });

  it('refuse values they cannot hold exactly', () => {
    for (const make of [
      () => new ObjectIdValue('xyz'),
      () => new Int32Value(2 ** 31),
      () => new Int32Value(1.5),
      () => new LongValue(2 ** 60),
      () => new LongValue('9223372036854775808'),
      () => new LongValue('1.5'),
      () => new Decimal128Value('1,5'),
      () => new BinaryValue(256, ''),
      () => new BinaryValue(0, 'not base64'),
      () => makeUuid('0f8f'),
      () => makeHexData(0, 'abc'),
      () => makeMd5('00'),
      () => new TimestampValue(2 ** 32, 0),
      () => new BSONRegExpValue('a', 'q'),
      () => makeIsoDate('yesterday-ish'),
    ]) {
      expect(make).toThrow();
    }
  });

  it('make version 4 UUIDs', () => {
    expect(makeUuid().toString()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('read dates outside JavaScript’s range as LongDate', () => {
    expect(dateFromMs(0n)).toEqual(new Date(0));
    expect(dateFromMs(8_640_000_000_000_001n)).toBeInstanceOf(LongDateValue);
  });

  it('are recognised by class, not by shape', () => {
    const copy = Object.create(null) as Record<symbol, unknown>;
    copy[SHOW] = () => 'forged';
    expect(isBsonClassValue(copy)).toBe(false);
    expect(isBsonClassValue(new Int32Value(1))).toBe(true);
  });
});
