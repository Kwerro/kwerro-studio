// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { parseDocumentText } from '../edit/document-text';
import { toExtendedJsonText } from '../ejson/text';
import type { BsonDocument } from '../ejson/value';
import { BsonDecodeError, decodeBsonDocument } from './decode';

declare const TextEncoder: new () => { encode: (text: string) => Uint8Array };

const int32 = (value: number): number[] => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, value, true);
  return [...bytes];
};
const cstring = (text: string): number[] => [...new TextEncoder().encode(text), 0];
const bsonString = (text: string): number[] => {
  const bytes = cstring(text);
  return [...int32(bytes.length), ...bytes];
};
/** A document of the given element bytes, its length filled in. */
const document = (...elements: number[][]): number[] => {
  const body = elements.flat();
  return [...int32(body.length + 5), ...body, 0];
};
const element = (type: number, key: string, ...value: number[]): number[] => [
  type,
  ...cstring(key),
  ...value,
];
const decode = (bytes: number[]): BsonDocument => decodeBsonDocument(Uint8Array.from(bytes));
const only = (...value: Parameters<typeof element>) => decode(document(element(...value)));

function codeOf(bytes: number[]): string {
  try {
    decode(bytes);
  } catch (error: unknown) {
    if (error instanceof BsonDecodeError) return error.code;
    throw error;
  }
  return 'decoded';
}

describe('decodeBsonDocument', () => {
  it('reads an empty document', () => {
    expect(decode(document())).toEqual({ type: 'document', fields: [] });
  });

  it('keeps fields in stored order, integer-like keys too, and repeated ones', () => {
    const bytes = document(
      element(0x0a, 'z'),
      element(0x0a, '2'),
      element(0x0a, '__proto__'),
      element(0x0a, 'z'),
    );
    expect(decode(bytes).fields.map(([key]) => key)).toEqual(['z', '2', '__proto__', 'z']);
  });

  it('reads deprecated types the driver would change', () => {
    const id = Array.from({ length: 12 }, (_, i) => i);
    expect(only(0x06, 'u').fields[0]![1]).toEqual({ type: 'undefined' });
    expect(only(0x0c, 'p', ...bsonString('a.b'), ...id).fields[0]![1]).toEqual({
      type: 'dbPointer',
      ref: 'a.b',
      id: { type: 'objectId', hex: '000102030405060708090a0b' },
    });
    expect(only(0x0e, 's', ...bsonString('sym')).fields[0]![1]).toEqual({
      type: 'symbol',
      value: 'sym',
    });
  });

  it('reads a timestamp with its halves the right way round', () => {
    expect(only(0x11, 't', ...int32(3), ...int32(-1)).fields[0]![1]).toEqual({
      type: 'timestamp',
      t: 0xffffffff,
      i: 3,
    });
  });

  it('keeps a byte order mark and text with NUL inside a string', () => {
    const text = '﻿a\0b';
    expect(only(0x02, 's', ...bsonString(text)).fields[0]![1]).toEqual({
      type: 'string',
      value: text,
    });
  });

  it('removes the repeated length of the old binary subtype', () => {
    const value = [...int32(6), 2, ...int32(2), 7, 8];
    expect(only(0x05, 'b', ...value).fields[0]![1]).toEqual({
      type: 'binary',
      base64: 'Bwg=',
      subType: '02',
    });
  });

  it('reads a value at an offset inside a larger buffer', () => {
    const bytes = document(element(0x10, 'n', ...int32(5)));
    const buffer = Uint8Array.from([1, 2, 3, ...bytes, 4]).subarray(3, 3 + bytes.length);
    expect(decodeBsonDocument(buffer).fields[0]![1]).toEqual({ type: 'int32', value: '5' });
  });

  it.each<[string, number[], string]>([
    ['nothing', [], 'truncated'],
    ['a length past the end', [...int32(99), 0], 'bad-length'],
    ['a length too small', [...int32(4), 0, 0, 0, 0], 'bad-length'],
    ['a negative length', [...int32(-5), 0], 'bad-length'],
    ['bytes after the document', [...document(), 0], 'bad-length'],
    ['no terminator', [...int32(5), 1], 'bad-length'],
    ['an unknown type', document(element(0x55, 'x')), 'bad-type'],
    ['a key without an end', [...int32(8), 0x0a, 0x61, 0x62, 0], 'truncated'],
    ['a boolean that is neither', document(element(0x08, 'b', 2)), 'bad-value'],
    ['a short number', document(element(0x12, 'n', 1, 2)), 'truncated'],
    ['a short ObjectId', document(element(0x07, 'i', 1, 2, 3)), 'truncated'],
    ['a string past its parent', document(element(0x02, 's', ...int32(500), 0)), 'bad-length'],
    ['a string of length zero', document(element(0x02, 's', ...int32(0), 0)), 'bad-length'],
    ['a string with no NUL', document(element(0x02, 's', ...int32(1), 65)), 'bad-length'],
    ['invalid UTF-8 in a value', document(element(0x02, 's', ...int32(2), 0xff, 0)), 'bad-utf8'],
    ['invalid UTF-8 in a key', document([0x0a, 0xff, 0]), 'bad-utf8'],
    ['a child longer than its parent', document(element(0x03, 'd', ...int32(99), 0)), 'bad-length'],
    ['binary past its parent', document(element(0x05, 'b', ...int32(99), 0)), 'bad-length'],
    ['a negative binary length', document(element(0x05, 'b', ...int32(-1), 0)), 'bad-length'],
    [
      'a false old binary length',
      document(element(0x05, 'b', ...int32(4), 2, ...int32(9))),
      'bad-length',
    ],
    [
      'code with scope past its parent',
      document(element(0x0f, 'c', ...int32(99), 0)),
      'bad-length',
    ],
  ])('refuses %s', (_label, bytes, code) => {
    expect(codeOf(bytes)).toBe(code);
  });

  it('refuses code with scope whose parts do not fill it', () => {
    const inner = [...bsonString('x'), ...document(), 0];
    const bytes = document(element(0x0f, 'c', ...int32(inner.length + 4), ...inner));
    expect(codeOf(bytes)).toBe('bad-length');
  });

  it('refuses nesting too deep to walk, before it runs out of stack', () => {
    let bytes = document();
    for (let depth = 0; depth < 1_000; depth++) bytes = document(element(0x03, 'd', ...bytes));
    expect(codeOf(bytes)).toBe('too-deep');
  });

  it('never fails with anything but its own error on damaged bytes', () => {
    const good = document(
      element(0x02, 's', ...bsonString('text')),
      element(0x03, 'd', ...document(element(0x10, 'n', ...int32(1)))),
      element(0x05, 'b', ...int32(2), 0, 1, 2),
      element(0x13, 'x', ...new Array<number>(16).fill(0)),
    );
    let seed = 12345;
    const random = (limit: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % limit;
    };
    for (let round = 0; round < 20_000; round++) {
      const bytes = [...good];
      for (let change = 0; change <= random(4); change++) {
        bytes[random(bytes.length)] = random(256);
      }
      expect(['decoded', 'truncated', 'bad-length', 'bad-type', 'bad-utf8', 'bad-value']).toContain(
        codeOf(bytes.slice(0, bytes.length - random(3))),
      );
    }
  });
});

describe('toExtendedJsonText', () => {
  const source = `{
    "z": { "$numberInt": "1" }, "2": { "$numberLong": "9007199254740993" },
    "small": { "$numberLong": "7" }, "whole": { "$numberDouble": "1.0" },
    "fraction": { "$numberDouble": "1.5" }, "nz": { "$numberDouble": "-0.0" },
    "nan": { "$numberDouble": "NaN" }, "inf": { "$numberDouble": "-Infinity" },
    "huge": { "$numberDouble": "1e+300" }, "dec": { "$numberDecimal": "1.10" },
    "recent": { "$date": { "$numberLong": "1700000000000" } },
    "old": { "$date": { "$numberLong": "-1" } },
    "far": { "$date": { "$numberLong": "253402300800000" } },
    "bin": { "$binary": { "base64": "AQI=", "subType": "80" } },
    "re": { "$regularExpression": { "pattern": "a\\"b", "options": "i" } },
    "ts": { "$timestamp": { "t": 1, "i": 2 } }, "min": { "$minKey": 1 }, "max": { "$maxKey": 1 },
    "code": { "$code": "x" }, "scoped": { "$code": "y", "$scope": { "n": { "$numberInt": "1" } } },
    "sym": { "$symbol": "s" }, "u": { "$undefined": true },
    "ptr": { "$dbPointer": { "$ref": "a.b", "$id": { "$oid": "000102030405060708090a0b" } } },
    "list": [{ "$numberInt": "1" }, "two", null, true, { "deep": { "$numberLong": "3" } }],
    "emptyDoc": {}, "emptyList": [], "text": "naïve ☕\\n\\"q\\""
  }`;
  const parsed = parseDocumentText(source);
  if (!parsed.ok) throw new Error('fixture does not parse');
  const value = parsed.value;

  it.each(['canonical', 'extended'] as const)('reads back identical from %s', (mode) => {
    const again = parseDocumentText(toExtendedJsonText(value, mode));
    expect(again).toEqual({ ok: true, value });
  });

  it('writes the extended form plainly where the type survives', () => {
    expect(JSON.parse(toExtendedJsonText(value, 'extended'))).toMatchObject({
      z: 1,
      2: { $numberLong: '9007199254740993' },
      small: { $numberLong: '7' },
      whole: { $numberDouble: '1.0' },
      fraction: 1.5,
      nz: { $numberDouble: '-0.0' },
      nan: { $numberDouble: 'NaN' },
      huge: { $numberDouble: '1e+300' },
      recent: { $date: '2023-11-14T22:13:20.000Z' },
      old: { $date: { $numberLong: '-1' } },
      far: { $date: { $numberLong: '253402300800000' } },
    });
  });

  it('never rounds an Int64 in relaxed text', () => {
    const relaxed = JSON.parse(toExtendedJsonText(value, 'relaxed')) as Record<string, unknown>;
    expect(relaxed['2']).toEqual({ $numberLong: '9007199254740993' });
    expect(relaxed['small']).toBe(7);
    expect(relaxed['whole']).toBe(1);
    expect(relaxed['nan']).toEqual({ $numberDouble: 'NaN' });
  });

  it('keeps integer-like keys in stored order in every mode', () => {
    for (const mode of ['relaxed', 'extended', 'canonical'] as const) {
      expect(toExtendedJsonText(value, mode).startsWith('{"z":')).toBe(true);
    }
  });
});
