// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { emptyQuery, type Query } from '@burrowly/shared';
import { noQuery, type TabQuery } from '../browse/store';
import {
  countQuery,
  findQuery,
  isSameRun,
  optionsInUse,
  queryErrors,
  resetQuery as resetIn,
  runQuery as runIn,
  scriptProblem,
  switchEditorMode,
  withResultSort,
} from './query-state';

const runQuery = (query: TabQuery) => runIn(query, 'users');
const resetQuery = (query: TabQuery) => resetIn(query, 'users');

const tab = (draft: Partial<Query> = {}, overrides: Partial<TabQuery> = {}): TabQuery => ({
  editorMode: 'fields',
  draft: { ...emptyQuery, ...draft },
  script: '',
  applied: noQuery,
  optionsOpen: false,
  sort: [],
  skip: 0,
  previousSkips: [],
  pageSize: 50,
  section: 'documents',
  view: 'tree',
  jsonMode: 'relaxed',
  ...overrides,
});

describe('runQuery', () => {
  it('applies the typed query and starts from the top', () => {
    const result = runQuery(
      tab(
        {
          filter: '{ a: 1 }',
          projection: '{ a: 1 }',
          sort: '{ b: -1, "2": 1 }',
          skip: 5,
          limit: 7,
        },
        { skip: 100, previousSkips: [0, 50] },
      ),
    );
    expect(result).toEqual({
      ok: true,
      update: {
        applied: { filter: '{ a: 1 }', projection: '{ a: 1 }', skip: 5, limit: 7 },
        sort: [
          ['b', -1],
          ['2', 1],
        ],
        skip: 0,
        previousSkips: [],
      },
    });
  });

  it('refuses a query that does not parse, with each part’s error', () => {
    const result = runQuery(tab({ filter: '{ a: 1 + 1 }', sort: '{ $natural: 1 }' }));
    expect(result).toEqual({
      ok: false,
      errors: {
        filter: { code: 'unexpectedToken', offset: 7, length: 1 },
        sort: { code: 'invalidSortField', offset: 2, length: 8 },
      },
    });
  });

  it('knows when a run would show the same results', () => {
    const shown = tab({ filter: '{ a: 1 }' }, { applied: { ...noQuery, filter: '{ a: 1 }' } });
    const result = runQuery(shown);
    expect(result.ok && isSameRun(shown, result.update)).toBe(true);
    const changed = runQuery(tab({ filter: '{ a: 2 }' }, { applied: shown.applied }));
    expect(changed.ok && isSameRun(shown, changed.update)).toBe(false);
  });
});

describe('queryErrors', () => {
  it('is empty for an empty or valid query', () => {
    expect(queryErrors(emptyQuery)).toEqual({});
    expect(queryErrors({ ...emptyQuery, filter: '{ a: /x/i }', sort: '{ a: 1 }' })).toEqual({});
  });
});

describe('result sort', () => {
  it('writes a header sort into the sort field and starts from the top', () => {
    expect(withResultSort(tab({ filter: '{ a: 1 }' }, { skip: 50 }), [['first name', -1]])).toEqual(
      {
        sort: [['first name', -1]],
        draft: { ...emptyQuery, filter: '{ a: 1 }', sort: '{ "first name": -1 }' },
        skip: 0,
        previousSkips: [],
      },
    );
    expect(withResultSort(tab({ sort: '{ a: 1 }' }), []).draft).toEqual(emptyQuery);
  });
});

describe('resetQuery', () => {
  it('clears the query but keeps the options row as it was', () => {
    const update = resetQuery(tab({ filter: '{ a: 1 }' }, { optionsOpen: true, sort: [['a', 1]] }));
    expect(update).toMatchObject({
      draft: emptyQuery,
      applied: noQuery,
      sort: [],
      optionsOpen: true,
    });
  });
});

describe('IPC queries', () => {
  it('leaves out what changes nothing', () => {
    expect(findQuery(noQuery)).toBeUndefined();
    expect(findQuery({ ...noQuery, filter: '  ' })).toBeUndefined();
    expect(findQuery({ ...noQuery, skip: 5 })).toBeUndefined();
    expect(findQuery({ ...noQuery, projection: '{ a: 1 }' })).toEqual({
      filter: '',
      projection: '{ a: 1 }',
    });
    expect(countQuery(noQuery)).toBeUndefined();
    expect(countQuery({ ...noQuery, projection: '{ a: 1 }' })).toBeUndefined();
    expect(countQuery({ ...noQuery, limit: 10 })).toEqual({ filter: '', skip: 0, limit: 10 });
  });
});

describe('optionsInUse', () => {
  it('lists the optional parts with content', () => {
    expect(optionsInUse(emptyQuery)).toEqual([]);
    expect(optionsInUse({ ...emptyQuery, sort: '{ a: 1 }', limit: 5 })).toEqual(['sort', 'limit']);
  });
});

describe('Script mode', () => {
  const script = (text: string, overrides: Partial<TabQuery> = {}) =>
    tab({}, { editorMode: 'script', script: text, ...overrides });

  it('runs the script, and the Fields draft follows it', () => {
    const result = runQuery(script('db.users.find({ a: 1 }, { a: 1 }).sort({ a: -1 }).limit(3)'));
    expect(result).toEqual({
      ok: true,
      update: {
        draft: { filter: '{ a: 1 }', projection: '{ a: 1 }', sort: '{ a: -1 }', skip: 0, limit: 3 },
        applied: { filter: '{ a: 1 }', projection: '{ a: 1 }', skip: 0, limit: 3 },
        sort: [['a', -1]],
        skip: 0,
        previousSkips: [],
      },
    });
  });

  it('refuses a script that does not parse or names another collection', () => {
    expect(runQuery(script('db.users.drop()'))).toMatchObject({
      ok: false,
      script: { error: { code: 'unsupportedMethod' } },
    });
    expect(scriptProblem('db.orders.find()', 'users')).toEqual({
      error: { code: 'notAQueryScript', offset: 3, length: 6 },
      message: 'This tab shows “users”, but the script names “orders”.',
    });
    expect(scriptProblem('find({ a: 1 })', 'users')).toBeUndefined();
  });

  it('switches from Fields to Script by writing the chain', () => {
    const fields = tab({ filter: '{ a: 1 }', limit: 5 });
    expect(switchEditorMode(fields, 'script', 'users')).toEqual({
      editorMode: 'script',
      script: 'db.users.find({ a: 1 })\n  .limit(5)',
    });
  });

  it('switches from Script to Fields only when the script parses', () => {
    expect(
      switchEditorMode(script('db.users.find({ a: 1 }).sort({ a: 1 })'), 'fields', 'users'),
    ).toEqual({
      editorMode: 'fields',
      draft: { filter: '{ a: 1 }', projection: '', sort: '{ a: 1 }', skip: 0, limit: 0 },
      optionsOpen: true,
    });
    expect(switchEditorMode(script('db.users.find({ a: '), 'fields', 'users')).toBeUndefined();
    expect(switchEditorMode(script('db.orders.find()'), 'fields', 'users')).toBeUndefined();
  });

  it('rewrites only the script’s sort call on a header click', () => {
    const update = withResultSort(script('db.users.find({ a: 1 }) // mine\n  .limit(5)'), [
      ['b', -1],
    ]);
    expect(update.script).toBe('db.users.find({ a: 1 }) // mine\n  .limit(5)\n  .sort({ b: -1 })');
    // A script with errors stays as typed; the results still re-sort.
    expect(withResultSort(script('db.users.find({'), [['b', 1]])).not.toHaveProperty('script');
  });

  it('resets to an empty script', () => {
    expect(resetQuery(script('db.users.find({ a: 1 })')).script).toBe('db.users.find({})');
  });
});
