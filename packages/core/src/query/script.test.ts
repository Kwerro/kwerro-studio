// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { Query } from '@burrowly/shared';
import type { QueryErrorCode } from './errors';
import { parseQueryScript, queryScriptText, withScriptSort, type QueryScript } from './script';

function script(text: string): QueryScript {
  const result = parseQueryScript(text);
  if (!result.ok) throw new Error(`${result.error.code} at ${result.error.offset}`);
  return result.value;
}

const parts = (value: QueryScript): Query => ({
  filter: value.filter,
  projection: value.projection,
  sort: value.sort,
  skip: value.skip,
  limit: value.limit,
});

describe('parseQueryScript', () => {
  it('reads a whole chain, keeping each part as written', () => {
    const value = script(`db.users.find(
  { age: { $gte: 30 } },   // adults
  { name: 1 }
)
  .sort({ age: -1 })
  .skip(10)
  .limit(50);`);
    expect(parts(value)).toEqual({
      filter: '{ age: { $gte: 30 } }',
      projection: '{ name: 1 }',
      sort: '{ age: -1 }',
      skip: 10,
      limit: 50,
    });
    expect(value.collection).toEqual({ name: 'users', offset: 3, length: 5 });
  });

  it.each<[string, string | undefined]>([
    ['find({})', undefined],
    ['find()', undefined],
    ['db.users.find()', 'users'],
    ['db.system.views.find()', 'system.views'],
    ['db.getCollection("first names").find()', 'first names'],
    ["db.getCollection('a\\'b').find()", "a'b"],
    ['db["2023"].find()', '2023'],
    ['db . users . find ( )', 'users'],
    ['db.find.find()', 'find'],
    ['db.getCollection.find()', 'getCollection'],
  ])('names the collection in %s', (text, name) => {
    expect(script(text).collection?.name).toBe(name);
  });

  it('takes methods in any order, and the projection either way', () => {
    expect(
      parts(script('find({ a: 1 }).limit(5).projection({ a: 1 }).skip(2).sort({ a: 1 })')),
    ).toEqual({
      filter: '{ a: 1 }',
      projection: '{ a: 1 }',
      sort: '{ a: 1 }',
      skip: 2,
      limit: 5,
    });
  });

  it('reads empty text as the whole collection', () => {
    expect(parts(script('  // nothing yet\n'))).toEqual({
      filter: '',
      projection: '',
      sort: '',
      skip: 0,
      limit: 0,
    });
  });

  it.each<[string, QueryErrorCode, string]>([
    ['db.users.drop()', 'unsupportedMethod', 'drop'],
    ['db.users.deleteMany({})', 'unsupportedMethod', 'deleteMany'],
    ['db.users.aggregate([])', 'unsupportedMethod', 'aggregate'],
    ['db.users.find().forEach(printjson)', 'unsupportedMethod', 'forEach'],
    ['db.users.find().toArray()', 'unsupportedMethod', 'toArray'],
    ['db.users.find().find()', 'unsupportedMethod', 'find'],
    ['db.users.find().sort({ a: 1 }).sort({ b: 1 })', 'duplicateMethod', 'sort'],
    ['db.users.find({}, { a: 1 }).projection({ b: 1 })', 'duplicateMethod', 'projection'],
    ['db.users.find().sort({ a: 2 })', 'invalidSortDirection', '2'],
    ['db.users.find().sort({ $natural: 1 })', 'invalidSortField', '$natural'],
    ['db.users.find().skip(-1)', 'invalidCount', '-1'],
    ['db.users.find().limit(1.5)', 'invalidCount', '1.5'],
    ['db.users.find().limit("5")', 'invalidCount', '"5"'],
    ['db.users.find(1)', 'expectedDocument', '1'],
    ['db.users.find({}, [])', 'expectedDocument', '[]'],
    ['db.users.find({ a: 1 + 1 })', 'unexpectedToken', '+'],
    ['db.users.find() db', 'trailingInput', 'db'],
    ['users.find()', 'notAQueryScript', 'users'],
    ['{ a: 1 }', 'notAQueryScript', '{'],
    ['db.users', 'notAQueryScript', 'users'],
  ])('refuses %s with %s at “%s”', (text, code, at) => {
    const result = parseQueryScript(text);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe(code);
    expect(text.slice(result.error.offset, result.error.offset + result.error.length)).toBe(at);
  });

  it('refuses calls with the wrong number of arguments', () => {
    for (const text of [
      'find({}, {}, {})',
      'find().sort()',
      'find().limit()',
      'find().skip(1, 2)',
    ]) {
      expect(parseQueryScript(text)).toMatchObject({
        ok: false,
        error: { code: 'invalidArguments' },
      });
    }
  });

  it('never evaluates anything', () => {
    const attempts = [
      'db.users.find({ $where: "1" }).forEach(function () { globalThis.__burrowlyScript = 1 })',
      'db.eval("globalThis.__burrowlyScript = 1")',
      '(function () { globalThis.__burrowlyScript = 1 })()',
      'db.users.find(globalThis.__burrowlyScript = 1)',
    ];
    for (const text of attempts) expect(parseQueryScript(text).ok).toBe(false);
    expect((globalThis as Record<string, unknown>)['__burrowlyScript']).toBeUndefined();
  });
});

describe('queryScriptText', () => {
  const query: Query = {
    filter: '{ age: { $gte: 30 } }',
    projection: '{ name: 1 }',
    sort: '{ age: -1 }',
    skip: 10,
    limit: 50,
  };

  it('writes the chain, one call per line', () => {
    expect(queryScriptText(query, 'users')).toBe(
      'db.users.find({ age: { $gte: 30 } }, { name: 1 })\n  .sort({ age: -1 })\n  .skip(10)\n  .limit(50)',
    );
    expect(
      queryScriptText({ filter: '', projection: '', sort: '', skip: 0, limit: 0 }, 'users'),
    ).toBe('db.users.find({})');
  });

  it.each(['users', 'system.views', 'first names', 'quote"d', '2023', 'ünï', 'a.1'])(
    'reads back to the same query for the collection “%s”',
    (collection) => {
      const value = script(queryScriptText(query, collection));
      expect(parts(value)).toEqual(query);
      expect(value.collection?.name).toBe(collection);
    },
  );

  it('keeps a filter written over several lines', () => {
    const multiline = { ...query, filter: '{\n  age: 1, // who\n}' };
    expect(parts(script(queryScriptText(multiline, 'users')))).toEqual(multiline);
  });
});

describe('withScriptSort', () => {
  const base = 'db.users.find({ a: 1 }) // mine\n  .sort({ a: 1 })\n  .limit(5)';

  it('rewrites only the sort call', () => {
    expect(withScriptSort(base, [['b', -1]])).toBe(
      'db.users.find({ a: 1 }) // mine\n  .sort({ b: -1 })\n  .limit(5)',
    );
  });

  it('removes the sort call, with its line', () => {
    expect(withScriptSort(base, [])).toBe('db.users.find({ a: 1 }) // mine\n  .limit(5)');
  });

  it('adds a sort call after the last call', () => {
    expect(withScriptSort('db.users.find({}).limit(5);', [['n', 1]])).toBe(
      'db.users.find({}).limit(5)\n  .sort({ n: 1 });',
    );
  });

  it('leaves a script that does not parse alone', () => {
    expect(withScriptSort('db.users.find({ a: }', [['n', 1]])).toBeUndefined();
  });
});
