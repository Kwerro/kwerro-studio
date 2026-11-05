// SPDX-License-Identifier: GPL-3.0-or-later

import {
  Binary,
  BSON,
  Code,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  ObjectId,
  Timestamp,
} from 'mongodb';
import { describe, expect, it } from 'vitest';
import { decodeBsonDocument, parseJsonFileDocument, toExtendedJsonText } from '@burrowly/core';
import { toDriverValue } from './to-driver';

/*
 * Burrowly's decoder and text writer against the driver's: what the driver
 * writes must read back the same, for values no hand-written list would hold.
 */

const seeded = (start: number) => {
  let seed = start;
  return (limit: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % limit;
  };
};

const canonical = (document: BSON.Document) => {
  const bytes = BSON.serialize(document);
  expect(toExtendedJsonText(decodeBsonDocument(bytes), 'canonical')).toBe(
    BSON.EJSON.stringify(
      BSON.deserialize(bytes, {
        promoteValues: false,
        promoteLongs: false,
        promoteBuffers: false,
        bsonRegExp: true,
      }),
      { relaxed: false },
    ),
  );
};

describe('against the driver', () => {
  it.each([
    '0',
    '-0',
    '0E+3',
    '0.00',
    '0E-6176',
    '1',
    '-1',
    '1.10',
    '1E+3',
    '1.23E+6144',
    '9.999999999999999999999999999999999E+6144',
    '1E-6176',
    '0.000001',
    '1E-7',
    '-1.234E-20',
    '1234567890123456789012345678901234',
    'NaN',
    'Infinity',
    '-Infinity',
  ])('writes Decimal128 %s as the driver does', (text) => {
    canonical({ value: Decimal128.fromString(text) });
  });

  it('writes random Decimal128 bit patterns as the driver does', () => {
    const random = seeded(7);
    for (let round = 0; round < 5_000; round++) {
      const bytes = Buffer.from(Array.from({ length: 16 }, () => random(256)));
      canonical({ value: new Decimal128(bytes) });
    }
  });

  it('writes random doubles as the driver does', () => {
    const random = seeded(11);
    const view = new DataView(new ArrayBuffer(8));
    for (let round = 0; round < 5_000; round++) {
      for (let byte = 0; byte < 8; byte++) view.setUint8(byte, random(256));
      canonical({ value: new Double(view.getFloat64(0)) });
    }
  });

  it('writes a document of many types as the driver does', () => {
    canonical({
      id: new ObjectId('64b7f0c2a1b2c3d4e5f60718'),
      int: new Int32(-7),
      long: Long.fromString('-9223372036854775808'),
      when: new Date(-1),
      binary: new Binary(Buffer.from([255, 0, 7]), 128),
      old: new Binary(Buffer.from([1, 2, 3]), 2),
      stamp: new Timestamp({ t: 0xffffffff, i: 0xffffffff }),
      code: new Code('x', { n: new Int32(1) }),
      max: new MaxKey(),
      text: 'é☕😀\u0000﻿',
      nested: { list: [[new Int32(1)], {}, []] },
    });
  });

  it.each(['canonical', 'extended'] as const)(
    'reads back the same bytes from a %s file document',
    (mode) => {
      const bytes = BSON.serialize({
        id: new ObjectId('64b7f0c2a1b2c3d4e5f60718'),
        int: new Int32(-7),
        long: Long.fromString('9007199254740993'),
        whole: new Double(1),
        negativeZero: new Double(-0),
        fraction: new Double(0.1),
        decimal: Decimal128.fromString('1.10'),
        when: new Date(1_700_000_000_000),
        before: new Date(-1),
        binary: new Binary(Buffer.from([255, 0, 7]), 128),
        stamp: new Timestamp({ t: 0xffffffff, i: 1 }),
        code: new Code('x', { n: new Int32(1) }),
        max: new MaxKey(),
        text: 'é☕😀\uFEFF',
        nested: { list: [[new Int32(1)], {}, []] },
      });
      const parsed = parseJsonFileDocument(toExtendedJsonText(decodeBsonDocument(bytes), mode));
      if (!parsed.ok) throw new Error(parsed.error.code);
      expect(Buffer.from(BSON.serialize(toDriverValue(parsed.value) as BSON.Document))).toEqual(
        Buffer.from(bytes),
      );
    },
  );
});
