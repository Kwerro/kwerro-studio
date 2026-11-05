// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { toExtendedJsonText } from '../ejson/text';
import type { BsonDocument } from '../ejson/value';
import {
  MAX_FIELD_PATH_DEPTH,
  MAX_FIELD_PATH_LENGTH,
  DocumentFieldMapper,
  FieldMappingError,
  checkFieldPaths,
  type FieldMove,
} from './field-mapping';
import { FileFormatError } from './file-error';
import { parseJsonFileDocument } from './json-document';

function documentOf(text: string): BsonDocument {
  const parsed = parseJsonFileDocument(text);
  if (!parsed.ok) throw new Error(parsed.error.code);
  return parsed.value;
}

const mapped = (text: string, moves: FieldMove[]) =>
  toExtendedJsonText(
    new DocumentFieldMapper(moves).apply(documentOf(text), { document: 1 }),
    'relaxed',
  );

describe('checkFieldPaths', () => {
  const codes = (...paths: (string | null)[]) => checkFieldPaths(paths);

  it('accepts names that can sit in one document', () => {
    expect(codes('a', 'b.c', 'b.d', 'e.f.g', '_id', '$x', null, null)).toEqual([]);
  });

  it('finds names that cannot be fields', () => {
    expect(codes('')).toEqual([{ index: 0, code: 'emptyName' }]);
    expect(codes('a.')).toEqual([{ index: 0, code: 'emptyName' }]);
    expect(codes('.a')).toEqual([{ index: 0, code: 'emptyName' }]);
    expect(codes('a..b')).toEqual([{ index: 0, code: 'emptyName' }]);
    expect(codes('a\0b')).toEqual([{ index: 0, code: 'invalidName' }]);
  });

  it('limits length and depth', () => {
    expect(codes('x'.repeat(MAX_FIELD_PATH_LENGTH))).toEqual([]);
    expect(codes('x'.repeat(MAX_FIELD_PATH_LENGTH + 1))).toEqual([
      { index: 0, code: 'nameTooLong' },
    ]);
    const deep = (levels: number) => Array.from({ length: levels }, () => 'a').join('.');
    expect(codes(deep(MAX_FIELD_PATH_DEPTH))).toEqual([]);
    expect(codes(deep(MAX_FIELD_PATH_DEPTH + 1))).toEqual([{ index: 0, code: 'tooDeep' }]);
  });

  it('finds names that would land on each other, in either order', () => {
    expect(codes('a', 'b', 'a')).toEqual([{ index: 2, code: 'duplicate' }]);
    expect(codes('a.b', 'a.b')).toEqual([{ index: 1, code: 'duplicate' }]);
    expect(codes('a', 'a.b')).toEqual([{ index: 1, code: 'conflict' }]);
    expect(codes('a.b', 'a')).toEqual([{ index: 1, code: 'conflict' }]);
  });

  it('copes with names from Object.prototype', () => {
    expect(codes('__proto__', 'constructor', 'toString.x')).toEqual([]);
  });

  it('handles the widest file in one pass', () => {
    const paths = Array.from({ length: 10_000 }, (_, column) => `group.c${column}`);
    expect(checkFieldPaths(paths)).toEqual([]);
  });
});

describe('DocumentFieldMapper', () => {
  it('leaves a document alone with no moves', () => {
    const text = '{"b":1,"a":{"c":2},"d":{}}';
    expect(mapped(text, [])).toBe(text);
  });

  it('renames, keeping the mapped fields first and the rest as they were', () => {
    expect(mapped('{"a":1,"b":2,"c":3}', [{ source: 'b', target: 'x' }])).toBe(
      '{"x":2,"a":1,"c":3}',
    );
  });

  it('reorders fields by mapping each to itself', () => {
    expect(
      mapped('{"a":1,"b":2,"c":3}', [
        { source: 'c', target: 'c' },
        { source: 'a', target: 'a' },
      ]),
    ).toBe('{"c":3,"a":1,"b":2}');
  });

  it('skips fields, even nested ones', () => {
    expect(mapped('{"a":1,"b":2}', [{ source: 'a', target: null }])).toBe('{"b":2}');
    expect(mapped('{"a":{"b":1,"c":2}}', [{ source: 'a.b', target: null }])).toBe('{"a":{"c":2}}');
  });

  it('moves fields into and out of nesting', () => {
    expect(mapped('{"a":1}', [{ source: 'a', target: 'x.y.z' }])).toBe('{"x":{"y":{"z":1}}}');
    expect(mapped('{"a":{"b":1}}', [{ source: 'a.b', target: 'c' }])).toBe('{"c":1}');
  });

  it('keeps a document it emptied out of the result, but one already empty in it', () => {
    expect(mapped('{"a":{"b":1},"c":{}}', [{ source: 'a.b', target: null }])).toBe('{"c":{}}');
  });

  it('joins a moved field with what stays beside it', () => {
    expect(mapped('{"a":{"b":1,"c":2}}', [{ source: 'a.b', target: 'a.x' }])).toBe(
      '{"a":{"x":1,"c":2}}',
    );
    expect(mapped('{"p":1,"a":{"c":{"d":2}}}', [{ source: 'p', target: 'a.c.e' }])).toBe(
      '{"a":{"c":{"e":1,"d":2}}}',
    );
  });

  it('skips sources a document does not have', () => {
    expect(mapped('{"a":1}', [{ source: 'z', target: 'y' }])).toBe('{"a":1}');
    expect(mapped('{"a":1}', [{ source: 'a.b', target: 'y' }])).toBe('{"a":1}');
    expect(mapped('{"a":[{"b":1}]}', [{ source: 'a.b', target: 'y' }])).toBe('{"a":[{"b":1}]}');
  });

  it('swaps two fields', () => {
    expect(
      mapped('{"a":1,"b":2}', [
        { source: 'a', target: 'b' },
        { source: 'b', target: 'a' },
      ]),
    ).toBe('{"b":1,"a":2}');
  });

  it('keeps every value exactly', () => {
    const text = '{"a":{"$numberLong":"9007199254740993"},"b":{"$numberDecimal":"1.10"}}';
    const moved = new DocumentFieldMapper([{ source: 'a', target: 'x' }]).apply(documentOf(text), {
      document: 1,
    });
    expect(toExtendedJsonText(moved, 'canonical')).toBe(
      '{"x":{"$numberLong":"9007199254740993"},"b":{"$numberDecimal":"1.10"}}',
    );
  });

  it('refuses a document that already holds the target, for that document alone', () => {
    const mapper = new DocumentFieldMapper([{ source: 'a', target: 'b' }]);
    const position = { document: 4, line: 5 };
    const clash = documentOf('{"a":1,"b":"secret"}');
    let error: unknown;
    try {
      mapper.apply(clash, position);
    } catch (caught: unknown) {
      error = caught;
    }
    expect(error).toBeInstanceOf(FileFormatError);
    expect(error).toMatchObject({ code: 'fieldClash', position });
    expect(JSON.stringify(error)).not.toContain('secret');
    expect(mapper.apply(documentOf('{"a":1}'), position).fields).toHaveLength(1);
  });

  it('refuses a clash inside nesting, or between a field and nesting', () => {
    const move = (target: string) => new DocumentFieldMapper([{ source: 'a', target }]);
    const document = documentOf('{"a":1,"n":{"b":2},"s":3}');
    expect(() => move('n.b').apply(document, { document: 1 })).toThrow(FileFormatError);
    expect(() => move('s.x').apply(document, { document: 1 })).toThrow(FileFormatError);
    expect(() => move('n').apply(document, { document: 1 })).toThrow(FileFormatError);
  });

  it('keeps a repeated key from a BSON file, moving only the first', () => {
    const repeated: BsonDocument = {
      type: 'document',
      fields: [
        ['a', { type: 'int32', value: '1' }],
        ['a', { type: 'int32', value: '2' }],
      ],
    };
    const mapper = new DocumentFieldMapper([{ source: 'a', target: 'b' }]);
    expect(toExtendedJsonText(mapper.apply(repeated, { document: 1 }), 'relaxed')).toBe(
      '{"b":1,"a":2}',
    );
  });

  it('refuses a mapping that was never checked', () => {
    expect(() => new DocumentFieldMapper([{ source: 'a', target: '' }])).toThrow(FieldMappingError);
    expect(
      () =>
        new DocumentFieldMapper([
          { source: 'a', target: 'x' },
          { source: 'a.b', target: 'y' },
        ]),
    ).toThrow(FieldMappingError);
    expect(
      () =>
        new DocumentFieldMapper([
          { source: 'a', target: 'x' },
          { source: 'b', target: 'x' },
        ]),
    ).toThrow(FieldMappingError);
  });

  it('allows many fields to be skipped', () => {
    const moves = [
      { source: 'a', target: null },
      { source: 'b', target: null },
    ];
    expect(mapped('{"a":1,"b":2,"c":3}', moves)).toBe('{"c":3}');
  });
});
