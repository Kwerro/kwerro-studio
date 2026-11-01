// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { linesToText, toJsonLines } from '../ejson/json-lines';
import { parseCanonical, type BsonValue } from '../ejson/value';
import type { QueryErrorCode } from './errors';
import { QUERY_TEXT_MAX_LENGTH } from '@burrowly/shared';
import { QUERY_MAX_DEPTH, parseQueryDocument, parseQuerySort } from './parse';
import { parseIsoDate } from './scalars';

const NOW = Date.UTC(2026, 9, 31, 12, 0, 0);

function parse(text: string): BsonValue {
  const result = parseQueryDocument(text, { now: () => NOW });
  if (!result.ok) throw new Error(`${result.error.code} at ${result.error.offset}`);
  return result.value;
}

/** The value of field `v` in `{ v: <text> }`. */
function value(text: string): BsonValue {
  const document = parse(`{ v: ${text} }`);
  if (document.type !== 'document' || !document.fields[0]) throw new Error('no field');
  return document.fields[0][1];
}

function failure(text: string): { code: QueryErrorCode; offset: number; length: number } {
  const result = parseQueryDocument(text, { now: () => NOW });
  if (result.ok) throw new Error('expected a syntax error');
  return result.error;
}

/** The error for `{ v: <text> }`, with the offset relative to `<text>`. */
function valueFailure(text: string): { code: QueryErrorCode; offset: number; length: number } {
  const error = failure(`{ v: ${text} }`);
  return { ...error, offset: error.offset - 5 };
}

describe('parseQueryDocument: syntax', () => {
  it('reads empty text, whitespace and comments as the empty document', () => {
    for (const text of ['', '   \n\t', '// nothing', '/* nothing */', '{}', ' { } ']) {
      expect(parse(text)).toEqual({ type: 'document', fields: [] });
    }
  });

  it('accepts strict JSON', () => {
    expect(parse('{"a": "x", "b": true, "c": null, "d": [1, "two"]}')).toEqual({
      type: 'document',
      fields: [
        ['a', { type: 'string', value: 'x' }],
        ['b', { type: 'boolean', value: true }],
        ['c', { type: 'null' }],
        [
          'd',
          {
            type: 'array',
            items: [
              { type: 'int32', value: '1' },
              { type: 'string', value: 'two' },
            ],
          },
        ],
      ],
    });
  });

  it('accepts what people type in a shell: unquoted keys, single quotes, trailing commas, comments', () => {
    const text = `{
      // who
      name: 'Ada', $or: [{ age: { $gt: 30, }, }, ],  /* status */ 'status': "active",
    }`;
    expect(parse(text)).toEqual(
      parse('{"name": "Ada", "$or": [{"age": {"$gt": 30}}], "status": "active"}'),
    );
  });

  it('accepts dotted paths and integers as unquoted keys', () => {
    const document = parse('{ address.city: 1, tags.0: 2, 7: 3, ünïcode_$: 4 }');
    expect(document.type === 'document' && document.fields.map(([key]) => key)).toEqual([
      'address.city',
      'tags.0',
      '7',
      'ünïcode_$',
    ]);
  });

  it('keeps field order, including integer-like keys that JavaScript objects move first', () => {
    const document = parse('{ b: 1, "2": 2, a: 3, "1": 4 }');
    expect(document.type === 'document' && document.fields.map(([key]) => key)).toEqual([
      'b',
      '2',
      'a',
      '1',
    ]);
  });

  it('reads string escapes as JavaScript does', () => {
    expect(value(String.raw`"a\"b\\c\n\t\r\b\f\v\0\x41B\u{1F600}\/\q"`)).toEqual({
      type: 'string',
      value: 'a"b\\c\n\t\r\b\f\v\0AB😀/q',
    });
    expect(value(`'it\\'s' `)).toEqual({ type: 'string', value: "it's" });
    expect(value('"line\\\ncontinued"')).toEqual({ type: 'string', value: 'linecontinued' });
    expect(value('"naïve ☕ 😀"')).toEqual({ type: 'string', value: 'naïve ☕ 😀' });
  });
});

describe('parseQueryDocument: numbers', () => {
  it.each([
    ['0', 'int32', '0'],
    ['42', 'int32', '42'],
    ['-2147483648', 'int32', '-2147483648'],
    ['2147483647', 'int32', '2147483647'],
    ['2147483648', 'int64', '2147483648'],
    ['-2147483649', 'int64', '-2147483649'],
    ['9007199254740993', 'int64', '9007199254740993'],
    ['9223372036854775807', 'int64', '9223372036854775807'],
    ['-9223372036854775808', 'int64', '-9223372036854775808'],
    ['9223372036854775808', 'double', '9223372036854775808.0'],
    ['0x1F', 'int32', '31'],
    ['-0x10', 'int32', '-16'],
    ['+5', 'int32', '5'],
    ['-0', 'double', '-0.0'],
    ['1.5', 'double', '1.5'],
    ['1.0', 'double', '1.0'],
    ['.25', 'double', '0.25'],
    ['2.', 'double', '2.0'],
    ['1e3', 'double', '1000.0'],
    ['-1.5e-7', 'double', '-1.5e-7'],
    ['1e400', 'double', 'Infinity'],
    ['NaN', 'double', 'NaN'],
    ['Infinity', 'double', 'Infinity'],
    ['-Infinity', 'double', '-Infinity'],
  ])('%s is %s %s', (text, type, expected) => {
    expect(value(text)).toEqual({ type, value: expected });
  });

  it.each(['007', '12abc', '5n', '0x', '1.2.3', '-', '- x', '1_000'])('refuses %s', (text) => {
    expect(valueFailure(text).code).toMatch(/invalidNumber|unexpectedToken|unexpectedEnd/);
  });
});

describe('parseQueryDocument: shell helpers', () => {
  const oid = '64b7f0f0f0f0f0f0f0f0f0f0';

  it.each<[string, BsonValue]>([
    [`ObjectId("${oid}")`, { type: 'objectId', hex: oid }],
    [`new ObjectId('${oid.toUpperCase()}')`, { type: 'objectId', hex: oid }],
    ['NumberInt(5)', { type: 'int32', value: '5' }],
    ['NumberInt("-7")', { type: 'int32', value: '-7' }],
    ['Int32(3.0)', { type: 'int32', value: '3' }],
    ['NumberLong("9223372036854775807")', { type: 'int64', value: '9223372036854775807' }],
    ['NumberLong(9007199254740993)', { type: 'int64', value: '9007199254740993' }],
    ['Long(5)', { type: 'int64', value: '5' }],
    ['Double(5)', { type: 'double', value: '5.0' }],
    ['Double("1.25")', { type: 'double', value: '1.25' }],
    ['NumberDecimal("1.10")', { type: 'decimal128', value: '1.10' }],
    ['Decimal128("-Infinity")', { type: 'decimal128', value: '-Infinity' }],
    // A number literal keeps its exact source text, not the nearest double.
    [
      'NumberDecimal(12345678901234567890.123456789)',
      { type: 'decimal128', value: '12345678901234567890.123456789' },
    ],
    ['NumberDecimal(42)', { type: 'decimal128', value: '42' }],
    ['ISODate("2024-05-01T10:30:00Z")', { type: 'date', ms: String(Date.UTC(2024, 4, 1, 10, 30)) }],
    ['ISODate()', { type: 'date', ms: String(NOW) }],
    ['new Date()', { type: 'date', ms: String(NOW) }],
    ['new Date(0)', { type: 'date', ms: '0' }],
    ['new Date("2024-05-01")', { type: 'date', ms: String(Date.UTC(2024, 4, 1)) }],
    [
      'UUID("0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a")',
      { type: 'binary', base64: 'D49qTnscTE6aQ0wubx0rOg==', subType: '04' },
    ],
    [
      'UUID("0f8f6a4e7b1c4c4e9a434c2e6f1d2b3a")',
      { type: 'binary', base64: 'D49qTnscTE6aQ0wubx0rOg==', subType: '04' },
    ],
    ['BinData(0, "AQI=")', { type: 'binary', base64: 'AQI=', subType: '00' }],
    ['BinData(128, "")', { type: 'binary', base64: '', subType: '80' }],
    ['HexData(5, "0102ff")', { type: 'binary', base64: 'AQL/', subType: '05' }],
    ['Timestamp(1700000000, 3)', { type: 'timestamp', t: 1700000000, i: 3 }],
    ['Timestamp({ i: 3, t: 4294967295 })', { type: 'timestamp', t: 4294967295, i: 3 }],
    ['RegExp("^a/b", "mi")', { type: 'regex', pattern: '^a/b', options: 'im' }],
    ['RegExp("x")', { type: 'regex', pattern: 'x', options: '' }],
    ['MinKey()', { type: 'minKey' }],
    ['MaxKey', { type: 'maxKey' }],
    ['Code("function (a) { return a; }")', { type: 'code', code: 'function (a) { return a; }' }],
  ])('%s', (text, expected) => {
    expect(value(text)).toEqual(expected);
  });

  it.each<[string, QueryErrorCode]>([
    ['ObjectId("xyz")', 'invalidObjectId'],
    ['ObjectId()', 'invalidObjectId'],
    ['NumberInt(2147483648)', 'invalidNumber'],
    ['NumberInt(1.5)', 'invalidNumber'],
    ['NumberLong("12a")', 'invalidNumber'],
    ['NumberDecimal("12345678901234567890123456789012345")', 'invalidDecimal'],
    ['NumberDecimal("one")', 'invalidDecimal'],
    ['ISODate("2024-02-30")', 'invalidDate'],
    ['ISODate("yesterday")', 'invalidDate'],
    ['Date("2024-01-01")', 'dateNeedsNew'],
    ['UUID()', 'invalidUuid'],
    ['BinData(300, "AQI=")', 'invalidBinary'],
    ['BinData(0, "not base64!")', 'invalidBinary'],
    ['Timestamp(-1, 0)', 'invalidTimestamp'],
    ['RegExp("a", "g")', 'invalidRegexFlags'],
    ['MinKey(1)', 'invalidArguments'],
    ['Code(1)', 'invalidArguments'],
    ['Code("a", "b")', 'invalidArguments'],
  ])('%s fails with %s over the whole call', (text, code) => {
    expect(valueFailure(text)).toEqual({ code, offset: 0, length: text.length });
  });
});

describe('parseQueryDocument: Extended JSON wrappers', () => {
  it('reads every canonical wrapper as core reads canonical Extended JSON', () => {
    const canonical = JSON.stringify({
      _id: { $oid: '64b7f0f0f0f0f0f0f0f0f0f0' },
      int32: { $numberInt: '7' },
      int64: { $numberLong: '9007199254740993' },
      double: { $numberDouble: '-0.0' },
      nan: { $numberDouble: 'NaN' },
      decimal: { $numberDecimal: '12345678901234567890.123456789' },
      date: { $date: { $numberLong: '-10000000000000' } },
      uuid: { $binary: { base64: 'D49qTnscTE6aQ0wubx0rOg==', subType: '04' } },
      binary: { $binary: { base64: 'AQI=', subType: '80' } },
      regex: { $regularExpression: { pattern: '^a.c$', options: 'imsux' } },
      timestamp: { $timestamp: { t: 1700000000, i: 3 } },
      min: { $minKey: 1 },
      max: { $maxKey: 1 },
      code: { $code: 'function () { return 1; }' },
      scoped: { $code: 'x', $scope: { a: { $numberInt: '1' } } },
      symbol: { $symbol: 's' },
      pointer: { $dbPointer: { $ref: 'c', $id: { $oid: '64b7f0f0f0f0f0f0f0f0f0f1' } } },
      ref: { $ref: 'c', $id: { $oid: '64b7f0f0f0f0f0f0f0f0f0f1' }, $db: 'db' },
      legacyBinary: { $binary: 'AQI=', $type: '5' },
    });
    expect(parse(canonical)).toEqual(parseCanonical(canonical));
  });

  it('reads relaxed wrappers', () => {
    expect(value('{ $date: "2024-05-01T10:30:00.250Z" }')).toEqual({
      type: 'date',
      ms: String(Date.UTC(2024, 4, 1, 10, 30, 0, 250)),
    });
    expect(value('{ $uuid: "0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a" }')).toEqual({
      type: 'binary',
      base64: 'D49qTnscTE6aQ0wubx0rOg==',
      subType: '04',
    });
  });

  it('leaves query operators alone', () => {
    expect(value('{ $regex: "^a", $options: "i" }')).toEqual({
      type: 'document',
      fields: [
        ['$regex', { type: 'string', value: '^a' }],
        ['$options', { type: 'string', value: 'i' }],
      ],
    });
  });

  it.each<[string, QueryErrorCode]>([
    ['{ $oid: 5 }', 'invalidObjectId'],
    ['{ $oid: "64b7f0f0f0f0f0f0f0f0f0f0", x: 1 }', 'invalidExtendedJson'],
    ['{ $numberLong: 5 }', 'invalidNumber'],
    ['{ $numberInt: "3000000000" }', 'invalidNumber'],
    ['{ $date: true }', 'invalidDate'],
    ['{ $undefined: true }', 'undefinedNotSupported'],
    ['{ $binary: { base64: "AQI=" } }', 'invalidBinary'],
    ['{ $regularExpression: { pattern: "a", options: "g" } }', 'invalidRegexFlags'],
  ])('%s fails with %s', (text, code) => {
    expect(valueFailure(text)).toEqual({ code, offset: 0, length: text.length });
  });
});

describe('parseQueryDocument: regular expressions', () => {
  it.each<[string, string, string]>([
    ['/^Ada/', '^Ada', ''],
    ['/ada/im', 'ada', 'im'],
    ['/a\\/b/', 'a\\/b', ''],
    ['/[/]x/', '[/]x', ''],
    ['/x/sux', 'x', 'sux'],
    ['/x/mi', 'x', 'im'],
  ])('%s', (text, pattern, options) => {
    expect(value(text)).toEqual({ type: 'regex', pattern, options });
  });

  it('refuses flags BSON lacks and unterminated literals', () => {
    expect(valueFailure('/a/g')).toEqual({ code: 'invalidRegexFlags', offset: 3, length: 1 });
    expect(valueFailure('/a/ii').code).toBe('invalidRegexFlags');
    expect(failure('{ v: /abc }').code).toBe('unterminatedRegex');
  });
});

describe('parseQueryDocument: errors', () => {
  it.each<[string, QueryErrorCode, number, number]>([
    ['{ a: foo }', 'unknownIdentifier', 5, 3],
    ['{ a: new Foo() }', 'unknownIdentifier', 9, 3],
    ['{ a: undefined }', 'undefinedNotSupported', 5, 9],
    ['{ a: 1 + 2 }', 'unexpectedToken', 7, 1],
    ['{ a: Date.now() }', 'unexpectedToken', 9, 1],
    ['{ a: this }', 'unknownIdentifier', 5, 4],
    ['{ a: `x` }', 'unexpectedToken', 5, 1],
    ['{ a: ObjectId("a" + "b") }', 'unexpectedToken', 18, 1],
    ['{ a: (1) }', 'unexpectedToken', 5, 1],
    ['{ a: 1, a: 2 }', 'duplicateKey', 8, 1],
    ['{ a 1 }', 'unexpectedToken', 4, 1],
    ['{ a: 1 b: 2 }', 'unexpectedToken', 7, 1],
    ['{ a: [1,, 2] }', 'unexpectedToken', 8, 1],
    ['{ a: 1', 'unexpectedEnd', 6, 0],
    ['{ a: "x }', 'unterminatedString', 5, 4],
    ['{ a: "x\ny" }', 'unterminatedString', 5, 2],
    ['{ a: "\\1" }', 'invalidEscape', 6, 2],
    ['{ /* a: 1 }', 'unterminatedComment', 2, 9],
    ['[1, 2]', 'notADocument', 0, 6],
    ['"text"', 'notADocument', 0, 6],
    ['{ $oid: "64b7f0f0f0f0f0f0f0f0f0f0" }', 'notADocument', 0, 36],
    ['{} {}', 'trailingInput', 3, 2],
    ['{ a: 1 };', 'trailingInput', 8, 1],
  ])('%s fails with %s at %i (+%i)', (text, code, offset, length) => {
    expect(failure(text)).toEqual({ code, offset, length });
  });

  it('never evaluates anything', () => {
    const attempts = [
      '{ a: (function () { globalThis.__burrowlyPwned = 1 })() }',
      '{ a: globalThis.__burrowlyPwned = 1 }',
      '{ a: eval("globalThis.__burrowlyPwned = 1") }',
      '{ a: new Function("globalThis.__burrowlyPwned = 1")() }',
      '{ a: ObjectId.constructor("globalThis.__burrowlyPwned = 1")() }',
      '{ "__proto__": { polluted: 1 }, constructor: { prototype: { polluted: 1 } } }',
    ];
    for (const text of attempts) parseQueryDocument(text);
    expect((globalThis as Record<string, unknown>)['__burrowlyPwned']).toBeUndefined();
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    // __proto__ is an ordinary field name.
    const document = parse('{ "__proto__": 1 }');
    expect(document.type === 'document' && document.fields[0]?.[0]).toBe('__proto__');
  });

  it('limits nesting and length', () => {
    const deep = '{ a: '.repeat(QUERY_MAX_DEPTH) + '1' + ' }'.repeat(QUERY_MAX_DEPTH);
    expect(parseQueryDocument(deep).ok).toBe(true);
    const tooDeep = '['.repeat(QUERY_MAX_DEPTH + 1);
    expect(failure(`{ a: ${tooDeep} }`).code).toBe('tooDeep');
    const long = `{ a: "${'x'.repeat(QUERY_TEXT_MAX_LENGTH)}" }`;
    expect(failure(long)).toMatchObject({ code: 'tooLong', offset: QUERY_TEXT_MAX_LENGTH });
  });
});

describe('parseIsoDate', () => {
  it.each<[string, number]>([
    ['2024-05-01', Date.UTC(2024, 4, 1)],
    ['2024-05-01T10:30', Date.UTC(2024, 4, 1, 10, 30)],
    ['2024-05-01 10:30:15', Date.UTC(2024, 4, 1, 10, 30, 15)],
    ['2024-05-01T10:30:15.123456Z', Date.UTC(2024, 4, 1, 10, 30, 15, 123)],
    ['2024-05-01T10:30:00+05:30', Date.UTC(2024, 4, 1, 5, 0)],
    ['2024-05-01T10:30:00-0200', Date.UTC(2024, 4, 1, 12, 30)],
    ['0050-01-01', -60589296000000],
    ['+012345-01-01', Date.UTC(12345, 0, 1)],
    ['2024-02-29', Date.UTC(2024, 1, 29)],
  ])('%s', (text, ms) => {
    expect(parseIsoDate(text)).toBe(ms);
  });

  it.each(['2023-02-29', '2024-13-01', '2024-01-01T24:00', '2024-01-01T10:60', '2024-1-1', ''])(
    'refuses %s',
    (text) => {
      expect(parseIsoDate(text)).toBeUndefined();
    },
  );

  it('reads a date and time without a zone as local time for new Date only', () => {
    const local = new Date(2024, 4, 1, 10, 30).getTime();
    expect(parseIsoDate('2024-05-01T10:30', { localTime: true })).toBe(local);
    expect(parseIsoDate('2024-05-01', { localTime: true })).toBe(Date.UTC(2024, 4, 1));
  });
});

describe('parseQuerySort', () => {
  it('reads ordered pairs, keeping integer-like keys in place', () => {
    expect(parseQuerySort('{ b: -1, "2": 1, a: 1.0, c: NumberLong(-1) }')).toEqual({
      ok: true,
      value: [
        ['b', -1],
        ['2', 1],
        ['a', 1],
        ['c', -1],
      ],
    });
    expect(parseQuerySort('')).toEqual({ ok: true, value: [] });
  });

  it.each<[string, QueryErrorCode, number, number]>([
    ['{ a: 2 }', 'invalidSortDirection', 5, 1],
    ['{ a: "asc" }', 'invalidSortDirection', 5, 5],
    ['{ a: { $meta: "textScore" } }', 'invalidSortDirection', 5, 22],
    ['{ $natural: 1 }', 'invalidSortField', 2, 8],
    ['{ "": 1 }', 'invalidSortField', 2, 2],
  ])('%s fails with %s', (text, code, offset, length) => {
    expect(parseQuerySort(text)).toEqual({ ok: false, error: { code, offset, length } });
  });

  it('allows at most 32 fields', () => {
    const fields = (n: number) =>
      `{ ${Array.from({ length: n }, (_, i) => `f${i}: 1`).join(', ')} }`;
    expect(parseQuerySort(fields(32)).ok).toBe(true);
    expect(parseQuerySort(fields(33))).toMatchObject({
      ok: false,
      error: { code: 'tooManySortFields' },
    });
  });
});

/** A small deterministic random generator, so failures reproduce. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

function randomValue(next: () => number, depth: number): BsonValue {
  const pick = <T>(items: T[]): T => items[Math.floor(next() * items.length)] as T;
  const int = (max: number) => Math.floor(next() * max);
  const leaves: (() => BsonValue)[] = [
    () => ({ type: 'string', value: pick(['', 'a', 'naïve ☕', '"q"\\', '\n\t', '😀']) }),
    () => ({ type: 'boolean', value: next() < 0.5 }),
    () => ({ type: 'null' }),
    () => ({ type: 'int32', value: String(int(4_000_000_000) - 2_000_000_000) }),
    () => ({ type: 'int64', value: pick(['9007199254740993', '-9223372036854775808', '5']) }),
    () => ({ type: 'double', value: pick(['1.0', '-0.0', '1.5e+300', 'NaN', '-Infinity', '0.1']) }),
    () => ({ type: 'decimal128', value: pick(['1.10', '-0', 'NaN', '1E+6111']) }),
    () => ({ type: 'objectId', hex: '64b7f0f0f0f0f0f0f0f0f0f' + String(int(10)) }),
    () => ({ type: 'date', ms: String(int(4_000_000_000_000) - 1_000_000_000_000) }),
    () => ({
      type: 'binary',
      base64: pick(['', 'AQI=', 'D49qTnscTE6aQ0wubx0rOg==']),
      subType: pick(['00', '04', '80']),
    }),
    () => ({
      type: 'regex',
      pattern: pick(['^a', 'a/b', '\\d+']),
      options: pick(['', 'i', 'imsux']),
    }),
    () => ({ type: 'timestamp', t: int(4_294_967_295), i: int(1000) }),
    () => ({ type: 'minKey' }),
    () => ({ type: 'maxKey' }),
    () => ({ type: 'symbol', value: 's' }),
    () => ({ type: 'code', code: 'function () {}' }),
  ];
  if (depth > 3 || next() < 0.5) return pick(leaves)();
  if (next() < 0.5) {
    return {
      type: 'array',
      items: Array.from({ length: int(4) }, () => randomValue(next, depth + 1)),
    };
  }
  const keys = ['a', '2', 'b.c', '$x', '', 'ünï', '1', 'z'];
  const fields: [string, BsonValue][] = [];
  for (const key of keys) {
    if (next() < 0.4) fields.push([key, randomValue(next, depth + 1)]);
  }
  // A document whose first key is `$x` is not a wrapper; others would be, so avoid them.
  return { type: 'document', fields };
}

describe('parseQueryDocument: properties', () => {
  it('reads canonical Extended JSON from core’s own writer back to the same value', () => {
    const next = random(42);
    for (let i = 0; i < 500; i += 1) {
      const fields: [string, BsonValue][] = [['root', randomValue(next, 0)]];
      const document: BsonValue = { type: 'document', fields };
      const text = linesToText(toJsonLines(document, 'canonical'));
      // Not parseCanonical: JSON.parse moves integer-like keys first; this parser keeps order.
      expect(parse(text)).toEqual(document);
    }
  });

  it('never throws on mangled input, and every error lies within the text', () => {
    const next = random(7);
    const seeds = [
      '{ name: "Ada", age: { $gte: NumberInt(30) }, tags: ["a", /x/i], at: ISODate("2024-01-01") }',
      "{ $or: [{ 'a.b': 1 }, { c: { $in: [1, 2.5, NumberLong('3')] } }], d: { $oid: '64b7f0f0f0f0f0f0f0f0f0f0' } }",
    ];
    const alphabet = '{}[]()"\':,./\\*-+0123456789eExn$ \n';
    for (let i = 0; i < 3_000; i += 1) {
      let text = seeds[i % seeds.length] ?? '';
      for (let edits = 1 + Math.floor(next() * 4); edits > 0; edits -= 1) {
        const at = Math.floor(next() * (text.length + 1));
        const char = alphabet[Math.floor(next() * alphabet.length)] ?? '';
        text =
          next() < 0.5
            ? text.slice(0, at) + char + text.slice(at)
            : text.slice(0, at) + text.slice(at + 1);
      }
      const result = parseQueryDocument(text);
      if (!result.ok) {
        expect(result.error.offset).toBeGreaterThanOrEqual(0);
        expect(result.error.offset + result.error.length).toBeLessThanOrEqual(text.length);
      }
    }
  });
});
