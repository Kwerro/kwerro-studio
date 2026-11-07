// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { toExtendedJsonText } from '../ejson/text';
import type { BsonDocument } from '../ejson/value';
import { BsonDocumentSplitter } from './bson-splitter';
import { FileFormatError } from './file-error';
import { parseJsonFileDocument } from './json-document';
import { JsonDocumentSplitter, readJsonPiece, type JsonPiece } from './json-splitter';

declare const TextEncoder: new () => { encode: (text: string) => Uint8Array };
declare const TextDecoder: new () => { decode: (bytes: Uint8Array) => string };

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function codeOf(text: string): string {
  const parsed = parseJsonFileDocument(text);
  return parsed.ok ? 'parsed' : parsed.error.code;
}

function split(bytes: Uint8Array, chunkSize = bytes.length || 1, maxBytes?: number): JsonPiece[] {
  const splitter = new JsonDocumentSplitter(maxBytes);
  const pieces: JsonPiece[] = [];
  for (let at = 0; at < bytes.length; at += chunkSize) {
    pieces.push(...splitter.push(bytes.subarray(at, at + chunkSize)));
  }
  splitter.finish();
  return pieces;
}

const texts = (source: string, chunkSize?: number) =>
  split(encode(source), chunkSize).map(({ bytes }) => decode(bytes));

function failure(run: () => unknown): FileFormatError {
  try {
    run();
  } catch (error: unknown) {
    if (error instanceof FileFormatError) return error;
    throw error;
  }
  throw new Error('expected a failure');
}

const splitFailure = (source: string) => failure(() => split(encode(source)));

describe('parseJsonFileDocument', () => {
  it('reads every kind of JSON value, keeping number types and field order', () => {
    const parsed = parseJsonFileDocument(
      '{ "z": 1, "2": 2147483648, "d": 1.0, "e": 1e3, "m": -0, "s": "a\\n\\u00e9\\ud83d\\ude00\\/", "b": true, "f": false, "n": null, "l": [1, [], {}] }',
    );
    expect(parsed).toEqual({
      ok: true,
      value: {
        type: 'document',
        fields: [
          ['z', { type: 'int32', value: '1' }],
          ['2', { type: 'int64', value: '2147483648' }],
          ['d', { type: 'double', value: '1.0' }],
          ['e', { type: 'double', value: '1000.0' }],
          ['m', { type: 'double', value: '-0.0' }],
          ['s', { type: 'string', value: 'a\né😀/' }],
          ['b', { type: 'boolean', value: true }],
          ['f', { type: 'boolean', value: false }],
          ['n', { type: 'null' }],
          [
            'l',
            {
              type: 'array',
              items: [
                { type: 'int32', value: '1' },
                { type: 'array', items: [] },
                { type: 'document', fields: [] },
              ],
            },
          ],
        ],
      },
    });
  });

  it('reads wrappers, and a key named __proto__ as data', () => {
    const parsed = parseJsonFileDocument(
      '{ "__proto__": { "$oid": "64b7f0c2a1b2c3d4e5f60718" }, "l": { "$numberLong": "9007199254740993" }, "u": { "$undefined": true } }',
    );
    expect(parsed).toEqual({
      ok: true,
      value: {
        type: 'document',
        fields: [
          ['__proto__', { type: 'objectId', hex: '64b7f0c2a1b2c3d4e5f60718' }],
          ['l', { type: 'int64', value: '9007199254740993' }],
          ['u', { type: 'undefined' }],
        ],
      },
    });
    expect(({} as Record<string, unknown>)['$oid']).toBeUndefined();
  });

  it.each<[string, string, string]>([
    ['an array', '[1]', 'notADocument'],
    ['a bare value', '1', 'notADocument'],
    ['a wrapper at the top', '{"$oid":"64b7f0c2a1b2c3d4e5f60718"}', 'notADocument'],
    ['a comment', '{ /* x */ "a": 1 }', 'unexpectedToken'],
    ['an unquoted key', '{ a: 1 }', 'unexpectedToken'],
    ['single quotes', "{ 'a': 1 }", 'unexpectedToken'],
    ['a trailing comma', '{ "a": 1, }', 'unexpectedToken'],
    ['a trailing array comma', '{ "a": [1,] }', 'unexpectedToken'],
    ['new Date()', '{ "a": new Date() }', 'unexpectedToken'],
    ['a helper', '{ "a": ObjectId("64b7f0c2a1b2c3d4e5f60718") }', 'unexpectedToken'],
    ['a regex literal', '{ "a": /x/ }', 'unexpectedToken'],
    ['undefined', '{ "a": undefined }', 'unexpectedToken'],
    ['NaN', '{ "a": NaN }', 'unexpectedToken'],
    ['Infinity', '{ "a": Infinity }', 'unexpectedToken'],
    ['a plus sign', '{ "a": +1 }', 'unexpectedToken'],
    ['hex', '{ "a": 0x10 }', 'unexpectedToken'],
    ['a leading zero', '{ "a": 007 }', 'invalidNumber'],
    ['a bare point', '{ "a": 1. }', 'invalidNumber'],
    ['a double too large', '{ "a": 1e400 }', 'invalidNumber'],
    ['an integer too large for Int64', '{ "a": 9223372036854775808 }', 'invalidNumber'],
    ['a repeated key', '{ "a": 1, "a": 2 }', 'duplicateKey'],
    ['a NUL in a key', '{ "a\\u0000b": 1 }', 'invalidEscape'],
    [
      'a NUL in a regex',
      '{ "a": { "$regularExpression": { "pattern": "\\u0000", "options": "" } } }',
      'invalidExtendedJson',
    ],
    ['a line break in a string', '{ "a": "x\ny" }', 'unterminatedString'],
    ['an unknown escape', '{ "a": "\\q" }', 'invalidEscape'],
    ['an octal escape', '{ "a": "\\1" }', 'invalidEscape'],
    ['a short \\u', '{ "a": "\\u12" }', 'invalidEscape'],
    ['half a pair, high', '{ "a": "\\ud83d" }', 'invalidEscape'],
    ['half a pair, low', '{ "a": "\\ude00" }', 'invalidEscape'],
    ['a high half before text', '{ "a": "\\ud83d\\u0041" }', 'invalidEscape'],
    ['a bad wrapper', '{ "a": { "$oid": "xyz" } }', 'invalidObjectId'],
    [
      'a wrapper with extra keys',
      '{ "a": { "$oid": "64b7f0c2a1b2c3d4e5f60718", "b": 1 } }',
      'invalidExtendedJson',
    ],
    ['text after the end', '{} {}', 'trailingInput'],
    ['an open document', '{ "a": 1', 'unexpectedEnd'],
    ['an open string', '{ "a": "x', 'unterminatedString'],
  ])('refuses %s', (_label, text, code) => {
    expect(codeOf(text)).toBe(code);
  });

  it('allows nesting to the limit of the BSON reader, and refuses more', () => {
    const nested = (levels: number) => `${'{"a":'.repeat(levels)}1${'}'.repeat(levels)}`;
    expect(codeOf(nested(201))).toBe('parsed');
    expect(codeOf(nested(202))).toBe('tooDeep');
    expect(codeOf(`{"a":${'['.repeat(1_000_000)}`)).toBe('tooDeep');
  });

  it('reads back what the exporter writes, in the modes that keep types', () => {
    const value: BsonDocument = {
      type: 'document',
      fields: [
        ['2', { type: 'int64', value: '9007199254740993' }],
        ['a', { type: 'double', value: '1.0' }],
        ['b', { type: 'double', value: '1.5' }],
        ['c', { type: 'date', ms: '1700000000000' }],
        ['d', { type: 'undefined' }],
        ['e', { type: 'regex', pattern: 'a"b', options: 'i' }],
      ],
    };
    for (const mode of ['canonical', 'extended'] as const) {
      expect(parseJsonFileDocument(toExtendedJsonText(value, mode))).toEqual({ ok: true, value });
    }
  });
});

describe('JsonDocumentSplitter', () => {
  const array = '[\n{"a":1},\n{"b":"}]"},\n{"c":[{"d":"\\""}]}\n]\n';
  const expected = ['{"a":1}', '{"b":"}]"}', '{"c":[{"d":"\\""}]}'];

  it('finds the documents of an array', () => {
    expect(texts(array)).toEqual(expected);
  });

  it('finds documents one after another, on lines or not', () => {
    expect(texts('{"a":1}\n{"b":"}]"}\r\n\r\n{"c":[{"d":"\\""}]}')).toEqual(expected);
    expect(texts('{"a":1}{"b":"}]"} {"c":[{"d":"\\""}]}')).toEqual(expected);
  });

  it.each([1, 2, 3, 5, 7])('finds the same documents in chunks of %i bytes', (size) => {
    expect(texts(array, size)).toEqual(expected);
    expect(texts(`\uFEFF${array}`, size)).toEqual(expected);
  });

  it('splits inside multi-byte text without damaging it', () => {
    expect(split(encode('{"a":"é☕😀"}'), 1).map((piece) => readJsonPiece(piece))).toEqual([
      { type: 'document', fields: [['a', { type: 'string', value: 'é☕😀' }]] },
    ]);
  });

  it('accepts files with nothing in them', () => {
    expect(texts('')).toEqual([]);
    expect(texts(' \n')).toEqual([]);
    expect(texts('[]')).toEqual([]);
    expect(texts('\uFEFF[ ]\n')).toEqual([]);
  });

  it('reports where each document starts', () => {
    const pieces = split(encode('[\n  {"a":1},\n  {"b":2}\n]'), 4);
    expect(pieces.map(({ document, line, column }) => [document, line, column])).toEqual([
      [1, 2, 3],
      [2, 3, 3],
    ]);
  });

  it.each<[string, string, string]>([
    ['text at the start', 'hello', 'notADocument'],
    ['a number in an array', '[1]', 'notADocument'],
    ['a value after a comma', '[{},1]', 'notADocument'],
    ['a trailing comma in the array', '[{},]', 'notADocument'],
    ['no comma between items', '[{} {}]', 'unexpectedToken'],
    ['a comma between lines', '{},\n{}', 'notADocument'],
    ['text after the array', '[{}] {}', 'trailingInput'],
    ['an array inside the stream', '{}\n[{}]', 'notADocument'],
    ['a file that stops in a document', '{"a":', 'unexpectedEnd'],
    ['a file that stops in an array', '[{}', 'unexpectedEnd'],
    ['a file that stops after a comma', '[{},', 'unexpectedEnd'],
    ['a raw line break in a string', '{"a":"x\n"}\n{}', 'unterminatedString'],
    ['half a byte order mark', '\u00ef{}', 'notADocument'],
  ])('stops at %s', (_label, source, code) => {
    expect(splitFailure(source).code).toBe(code);
  });

  it('stops at half a byte order mark, however the chunks fall', () => {
    const bytes = Uint8Array.from([0xef, 0xbb, ...encode('{}')]);
    for (const size of [1, 2, 8]) {
      expect(failure(() => split(bytes, size)).code).toBe('unexpectedToken');
    }
  });

  it('holds no more than the limit, whatever the chunks', () => {
    const big = `{"a":"${'x'.repeat(200)}"}`;
    for (const size of [1, 16, 4096]) {
      expect(failure(() => split(encode(big), size, 100)).code).toBe('tooLong');
    }
    expect(split(encode(big), 16, 300)).toHaveLength(1);
  });

  it('stops holding a document that never ends, while it is still arriving', () => {
    const splitter = new JsonDocumentSplitter(100);
    const chunk = encode('x'.repeat(40));
    splitter.push(encode('{"a":"'));
    splitter.push(chunk);
    splitter.push(chunk);
    expect(failure(() => splitter.push(chunk)).code).toBe('tooLong');
  });

  it('survives a million open brackets without using the stack', () => {
    const open = encode(`{"a":${'['.repeat(1_000_000)}`);
    expect(failure(() => split(open, 65_536)).code).toBe('unexpectedEnd');
  });

  it('gives positions and codes only, never what the file holds', () => {
    const error = splitFailure('{"secret":"x\n"}');
    expect(error.message).toBe('invalid file: unterminatedString');
    expect(JSON.stringify(error)).not.toContain('secret');
    expect(error.position).toEqual({ document: 1, line: 1, column: 1 });
  });
});

describe('a fault after good documents in the same chunk', () => {
  it('gives the JSON documents first, then the fault', () => {
    const splitter = new JsonDocumentSplitter();
    expect(splitter.push(encode('{"a":1}\n{"a":2}\nnot json'))).toHaveLength(2);
    expect(() => splitter.finish()).toThrow(FileFormatError);
    expect(() => splitter.push(encode('{"a":3}'))).toThrow(FileFormatError);
  });

  it('gives the BSON documents first, then the fault', () => {
    const splitter = new BsonDocumentSplitter();
    const good = [5, 0, 0, 0, 0];
    expect(splitter.push(Uint8Array.from([...good, ...good, 1, 0, 0, 0, 0]))).toHaveLength(2);
    expect(() => splitter.finish()).toThrow(FileFormatError);
    expect(() => splitter.push(Uint8Array.from(good))).toThrow(FileFormatError);
  });

  it('throws at once when nothing came before', () => {
    expect(() => new JsonDocumentSplitter().push(encode('not json'))).toThrow(FileFormatError);
    const bad = Uint8Array.from([1, 0, 0, 0, 0]);
    expect(() => new BsonDocumentSplitter().push(bad)).toThrow(FileFormatError);
  });
});

describe('readJsonPiece', () => {
  it('reports a fault at its line and column in the file, leaving other documents', () => {
    const pieces = split(encode('[\n{"good":1},\n{\n  "a": 1,\n  "a": 2\n},\n{"good":2}\n]'));
    expect(pieces).toHaveLength(3);
    const error = failure(() => readJsonPiece(pieces[1]!));
    expect(error.code).toBe('duplicateKey');
    expect(error.position).toEqual({ document: 2, line: 5, column: 3 });
    expect(readJsonPiece(pieces[2]!).fields).toHaveLength(1);
  });

  it('refuses invalid UTF-8 by position', () => {
    const bytes = Uint8Array.from([...encode('{"a":"'), 0xff, ...encode('"}')]);
    const [piece] = split(bytes);
    const error = failure(() => readJsonPiece(piece!));
    expect(error.code).toBe('invalidUtf8');
    expect(error.position).toEqual({ document: 1, line: 1, column: 1 });
  });

  it('treats a mismatched bracket as a fault in that document', () => {
    const [piece, next] = split(encode('{"a":[1}]\n{"b":2}'));
    expect(failure(() => readJsonPiece(piece!)).code).toBe('unexpectedToken');
    expect(readJsonPiece(next!).fields).toHaveLength(1);
  });
});

describe('BsonDocumentSplitter', () => {
  const doc = (body: number[]): number[] => {
    const length = body.length + 5;
    return [length & 255, (length >> 8) & 255, 0, 0, ...body, 0];
  };
  const first = doc([0x0a, 0x61, 0]);
  const second = doc([]);
  const third = doc(new Array<number>(300).fill(1));
  const file = Uint8Array.from([...first, ...second, ...third]);

  function pieces(bytes: Uint8Array, size: number, maxBytes?: number) {
    const splitter = new BsonDocumentSplitter(maxBytes);
    const found = [];
    for (let at = 0; at < bytes.length; at += size) {
      found.push(...splitter.push(bytes.subarray(at, at + size)));
    }
    splitter.finish();
    return found;
  }

  it.each([1, 2, 3, 4, 5, 6, 7, 64, 100_000])(
    'finds the same documents in chunks of %i bytes',
    (size) => {
      const found = pieces(file, size);
      expect(found.map(({ bytes }) => [...bytes])).toEqual([first, second, third]);
      expect(found.map(({ document, offset }) => [document, offset])).toEqual([
        [1, 0],
        [2, first.length],
        [3, first.length + second.length],
      ]);
    },
  );

  it('accepts an empty file', () => {
    expect(pieces(new Uint8Array(0), 1)).toEqual([]);
  });

  it.each<[string, number[], string, number]>([
    ['a length too small', [...first, 4, 0, 0, 0], 'bad-length', 2],
    ['a negative length', [255, 255, 255, 255], 'bad-length', 1],
    ['a length over the limit', [255, 255, 255, 127], 'bad-length', 1],
    ['a file that stops in a length', [...first, 9, 0], 'truncated', 2],
    ['a file that stops in a document', [...first, 9, 0, 0, 0, 1], 'truncated', 2],
  ])('stops at %s', (_label, bytes, code, document) => {
    for (const size of [1, 3, 1_000]) {
      const error = failure(() => pieces(Uint8Array.from(bytes), size));
      expect(error.code).toBe(code);
      expect(error.position.document).toBe(document);
    }
  });

  it('never allocates for a length over the limit', () => {
    const error = failure(() => pieces(Uint8Array.from([0, 0, 0, 1]), 4, 1_000));
    expect(error.code).toBe('bad-length');
  });
});
