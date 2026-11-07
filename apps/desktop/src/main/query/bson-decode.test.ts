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
import {
  type BsonDocument,
  BsonEncodeError,
  decimal128Bytes,
  decodeBsonDocument,
  encodeBsonDocument,
  parseJsonFileDocument,
  toExtendedJsonText,
} from '@burrowly/core';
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

describe('encodeBsonDocument', () => {
  const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
  const again = (bytes: Uint8Array) => encodeBsonDocument(decodeBsonDocument(bytes));

  it('writes back the driver’s bytes for every type it can write', () => {
    const written = BSON.serialize({
      double: new BSON.Double(1),
      negativeZero: new BSON.Double(-0),
      nan: new BSON.Double(NaN),
      infinity: new BSON.Double(-Infinity),
      small: new BSON.Double(5e-324),
      text: 'é😀',
      nested: { z: 1, b: [1, 'two', { three: 3 }], empty: {}, none: [] },
      binary: new BSON.Binary(Buffer.from('hi'), 5),
      old: new BSON.Binary(Buffer.from('hi'), 2),
      uuid: new BSON.UUID('07070707-0707-4707-8707-070707070707'),
      empty: new BSON.Binary(Buffer.alloc(0), 0),
      objectId: new BSON.ObjectId('507f1f77bcf86cd799439011'),
      yes: true,
      no: false,
      date: new Date(-1000),
      nothing: null,
      regex: new BSON.BSONRegExp('a"b', 'im'),
      code: new BSON.Code('x'),
      scoped: new BSON.Code('x', { a: 1 }),
      int32: new BSON.Int32(-2147483648),
      int64: BSON.Long.fromString('-9223372036854775808'),
      timestamp: new BSON.Timestamp({ t: 4294967295, i: 7 }),
      min: new BSON.MinKey(),
      max: new BSON.MaxKey(),
    });
    expect(hex(again(written))).toBe(hex(written));
  });

  it('writes back documents far larger than its first buffer, whatever they hold', () => {
    const fields = Object.fromEntries(
      Array.from({ length: 5_000 }, (_, n) => [
        `field${n}`,
        [n, new BSON.Double(n + 0.5), BSON.Long.fromNumber(n), new Date(n), String(n), n % 2 === 0][
          n % 6
        ],
      ]),
    );
    const written = BSON.serialize({ ...fields, big: 'é'.repeat(3_000_000) });
    expect(hex(again(written))).toBe(hex(written));
  });

  it('keeps the order of keys that look like numbers', () => {
    const bytes = encodeBsonDocument({
      type: 'document',
      fields: [
        ['z', { type: 'int32', value: '1' }],
        ['2', { type: 'int32', value: '2' }],
      ],
    });
    expect(decodeBsonDocument(bytes).fields.map(([key]) => key)).toEqual(['z', '2']);
  });

  it('writes the deprecated types the driver cannot', () => {
    // {u: undefined, p: DBPointer("c", 507f…), s: Symbol("x")}
    const pointer = Buffer.from(
      '0675000c70000200000063' + '00' + '507f1f77bcf86cd799439011' + '0e73000200000078' + '00',
      'hex',
    );
    const bytes = Buffer.alloc(pointer.length + 5);
    bytes.writeInt32LE(bytes.length, 0);
    pointer.copy(bytes, 4);
    expect(hex(again(bytes))).toBe(hex(bytes));
  });

  it('writes the same decimals as the driver', () => {
    for (const text of [
      '0',
      '-0',
      '1.10',
      '-1.10',
      '12345678901234567890123456789012.34',
      '9.999999999999999999999999999999999E+6144',
      '1E-6176',
      '0E+6111',
      '0E-6176',
      '1E+6111',
      '1.5E+10',
      'Infinity',
      '-Infinity',
      'NaN',
    ]) {
      const value = decimal128Bytes(text);
      expect(value && Buffer.from(value).toString('hex'), text).toBe(
        Buffer.from(BSON.Decimal128.fromString(text).bytes).toString('hex'),
      );
    }
  });

  it('reads every decimal back as the same text', () => {
    for (const text of ['1.10', '-0.001', '1E+3', '1.23E-400']) {
      const bytes = encodeBsonDocument({
        type: 'document',
        fields: [['d', { type: 'decimal128', value: text }]],
      });
      const [field] = decodeBsonDocument(bytes).fields;
      expect(field?.[1]).toEqual({
        type: 'decimal128',
        value: BSON.Decimal128.fromString(text).toString(),
      });
    }
  });

  it('moves zeros to bring a decimal into range, and rounds nothing', () => {
    expect(decimal128Bytes('1E+6144')).toBeDefined();
    expect(decimal128Bytes('10E-6177')).toBeDefined();
    expect(decimal128Bytes('1E-6177')).toBeUndefined();
    expect(decimal128Bytes('1E+6146')).toBeUndefined();
    expect(decimal128Bytes('1234567890123456789012345678901234.5')).toBeUndefined();
    expect(decimal128Bytes('abc')).toBeUndefined();
    expect(decimal128Bytes('.')).toBeUndefined();
  });

  const refused = (fields: BsonDocument['fields']) => {
    try {
      encodeBsonDocument({ type: 'document', fields });
    } catch (error: unknown) {
      if (error instanceof BsonEncodeError) return error.code;
      throw error;
    }
    return 'written';
  };

  it('refuses what BSON cannot hold, and changes nothing', () => {
    expect(refused([['a\0b', { type: 'null' }]])).toBe('bad-key');
    expect(refused([['r', { type: 'regex', pattern: 'a\0', options: '' }]])).toBe('bad-value');
    expect(refused([['n', { type: 'int32', value: '2147483648' }]])).toBe('bad-value');
    expect(refused([['n', { type: 'int64', value: '9223372036854775808' }]])).toBe('bad-value');
    expect(refused([['n', { type: 'int64', value: 'x' }]])).toBe('bad-value');
    expect(refused([['d', { type: 'date', ms: '9223372036854775808' }]])).toBe('bad-value');
    expect(refused([['o', { type: 'objectId', hex: 'abc' }]])).toBe('bad-value');
    expect(refused([['d', { type: 'decimal128', value: '1E+9999' }]])).toBe('bad-value');
    expect(refused([['b', { type: 'binary', base64: '', subType: 'zz' }]])).toBe('bad-value');
  });

  it('refuses a document over the server’s limit, while growing it', () => {
    const big = 'x'.repeat(9 * 1024 * 1024);
    const fields: BsonDocument['fields'] = [
      ['a', { type: 'string', value: big }],
      ['b', { type: 'string', value: big }],
    ];
    expect(refused(fields)).toBe('too-large');
    expect(refused(fields.slice(0, 1))).toBe('written');
  });
});
