// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { emptyQuery, type Query } from '@burrowly/shared';
import { noQuery, type TabQuery } from '../browse/store';
import {
  MAX_RESULTS,
  countQuery,
  findQuery,
  isSameRun,
  optionsInUse,
  queryErrors,
  resetQuery as resetIn,
  runQuery as runIn,
  runSpan,
  scriptProblems,
  selectResult,
  switchEditorMode,
  withResultSort,
  type RunTarget,
} from './query-state';

const CURSOR: RunTarget = { start: 0, end: 0 };
const runQuery = (query: TabQuery, target: RunTarget = CURSOR) => runIn(query, 'users', target);
const resetQuery = (query: TabQuery) => resetIn(query, 'users');

const tab = (draft: Partial<Query> = {}, overrides: Partial<TabQuery> = {}): TabQuery => ({
  editorMode: 'fields',
  draft: { ...emptyQuery, ...draft },
  script: '',
  applied: noQuery,
  results: [],
  activeResult: 0,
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

describe('runQuery in Fields mode', () => {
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
        results: [],
        activeResult: 0,
      },
    });
  });

  it('refuses a query that does not parse, naming the first part to fix', () => {
    expect(runQuery(tab({ filter: '{ a: 1 + 1 }', sort: '{ $natural: 1 }' }))).toEqual({
      ok: false,
      notice: 'The query was not run: fix the marked filter first.',
      openOptions: false,
    });
    expect(runQuery(tab({ sort: '{ a: 2 }' }))).toEqual({
      ok: false,
      notice: 'The query was not run: fix the marked sort first.',
      openOptions: true,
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
  it('clears the query and the results but keeps the options row as it was', () => {
    const update = resetQuery(tab({ filter: '{ a: 1 }' }, { optionsOpen: true, sort: [['a', 1]] }));
    expect(update).toMatchObject({
      draft: emptyQuery,
      applied: noQuery,
      sort: [],
      results: [],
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

  const three = [
    'db.users.find({ a: 1 }).sort({ a: -1 })',
    '',
    'db.users.find({ b: 2 })',
    '  .limit(3)',
    '',
    'find({ c: 3 })',
  ].join('\n');
  const at = (needle: string): { start: number; end: number } => {
    const offset = three.indexOf(needle);
    return { start: offset, end: offset };
  };

  it('runs the one query of a script, and the Fields draft follows it', () => {
    const result = runQuery(script('db.users.find({ a: 1 }, { a: 1 }).sort({ a: -1 }).limit(3)'));
    expect(result).toEqual({
      ok: true,
      update: {
        draft: { filter: '{ a: 1 }', projection: '{ a: 1 }', sort: '{ a: -1 }', skip: 0, limit: 3 },
        applied: { filter: '{ a: 1 }', projection: '{ a: 1 }', skip: 0, limit: 3 },
        sort: [['a', -1]],
        skip: 0,
        previousSkips: [],
        results: [],
        activeResult: 0,
      },
    });
  });

  it('runs the query at the cursor', () => {
    const result = runQuery(script(three), at('.limit'));
    expect(result).toMatchObject({
      ok: true,
      update: { applied: { filter: '{ b: 2 }', limit: 3 }, sort: [], results: [] },
    });
    // With several queries, the Fields draft is left alone.
    expect(result.ok && 'draft' in result.update).toBe(false);
  });

  it('runs every query a selection touches, and Run All runs them all', () => {
    const selected = runQuery(script(three), {
      start: three.indexOf('a: 1'),
      end: three.indexOf('b: 2'),
    });
    expect(selected).toMatchObject({
      ok: true,
      update: {
        applied: { filter: '{ a: 1 }' },
        sort: [['a', -1]],
        results: [{ line: 1 }, { line: 3 }],
        activeResult: 0,
      },
    });
    const all = runQuery(script(three), 'all');
    expect(all.ok && all.update.results?.map((view) => view.applied.filter)).toEqual([
      '{ a: 1 }',
      '{ b: 2 }',
      '{ c: 3 }',
    ]);
  });

  it('still runs a good query when another one is broken, but not Run All', () => {
    const broken = 'db.users.find({ a: 1 })\ndb.users.find({ b: })';
    expect(runQuery(script(broken), { start: 3, end: 3 })).toMatchObject({ ok: true });
    expect(runQuery(script(broken), 'all')).toEqual({
      ok: false,
      notice: 'The query was not run: fix the marked script first.',
    });
  });

  it('refuses queries on another collection, too many queries, and an empty script', () => {
    expect(runQuery(script('db.orders.find()'))).toMatchObject({ ok: false });
    expect(scriptProblems('db.users.find()\ndb.orders.find()', 'users')).toEqual([
      {
        error: { code: 'notAQueryScript', offset: 19, length: 6 },
        message: 'This tab shows “users”, but the script names “orders”.',
      },
    ]);
    const many = Array.from({ length: MAX_RESULTS + 1 }, () => 'find({})').join('\n');
    expect(runQuery(script(many), 'all')).toEqual({
      ok: false,
      notice: `Run at most ${MAX_RESULTS} queries at once.`,
    });
    expect(runQuery(script('  // nothing yet'))).toMatchObject({ ok: false });
  });

  it('shows another result, keeping where the one shown was paged to', () => {
    const all = runQuery(script(three), 'all');
    if (!all.ok) throw new Error('expected a run');
    const shown = { ...script(three), ...all.update, skip: 50, previousSkips: [0] };
    const update = selectResult(shown, 2);
    expect(update).toMatchObject({ activeResult: 2, applied: { filter: '{ c: 3 }' }, skip: 0 });
    expect(update.results?.[0]).toMatchObject({ skip: 50, previousSkips: [0] });
  });

  it('marks the query a cursor would run', () => {
    expect(runSpan(three, at('.limit'))).toEqual({
      start: three.indexOf('db.users.find({ b'),
      end: three.indexOf('\n\nfind'),
    });
    expect(runSpan('', { start: 0, end: 0 })).toBeUndefined();
  });

  it('switches from Fields to Script by writing the chain', () => {
    const fields = tab({ filter: '{ a: 1 }', limit: 5 });
    expect(switchEditorMode(fields, 'script', 'users')).toEqual({
      ok: true,
      update: { editorMode: 'script', script: 'db.users.find({ a: 1 })\n  .limit(5)' },
    });
  });

  it('switches from Script to Fields only for one query that parses', () => {
    expect(
      switchEditorMode(script('db.users.find({ a: 1 }).sort({ a: 1 })'), 'fields', 'users'),
    ).toEqual({
      ok: true,
      update: {
        editorMode: 'fields',
        draft: { filter: '{ a: 1 }', projection: '', sort: '{ a: 1 }', skip: 0, limit: 0 },
        optionsOpen: true,
      },
    });
    expect(switchEditorMode(script('db.users.find({ a: '), 'fields', 'users')).toEqual({
      ok: false,
      notice: 'Fix the marked script before switching to Fields.',
    });
    expect(switchEditorMode(script('db.orders.find()'), 'fields', 'users')).toMatchObject({
      ok: false,
    });
    expect(switchEditorMode(script(three), 'fields', 'users')).toEqual({
      ok: false,
      notice: 'Fields mode holds one query, and this script has 3. Run them here, or keep one.',
    });
  });

  it('rewrites only the sort call of a one-query script on a header click', () => {
    const update = withResultSort(script('db.users.find({ a: 1 }) // mine\n  .limit(5)'), [
      ['b', -1],
    ]);
    expect(update.script).toBe('db.users.find({ a: 1 }) // mine\n  .limit(5)\n  .sort({ b: -1 })');
    // A script with errors, or several queries, stays as typed; the results still re-sort.
    expect(withResultSort(script('db.users.find({'), [['b', 1]])).not.toHaveProperty('script');
    expect(withResultSort(script(three), [['b', 1]])).not.toHaveProperty('script');
  });

  it('resets to an empty script', () => {
    expect(resetQuery(script('db.users.find({ a: 1 })')).script).toBe('db.users.find({})');
  });
});
