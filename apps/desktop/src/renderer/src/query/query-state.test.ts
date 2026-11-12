// SPDX-License-Identifier: GPL-3.0-or-later

import { emptyPipeline } from '../aggregate/pipeline-state';
import { describe, expect, it } from 'vitest';
import { emptyQuery, type Query } from '@burrowly/shared';
import { noQuery, type ResultView, type TabQuery } from '../browse/store';
import {
  MAX_RESULTS,
  countQuery,
  closeResult,
  explainQuery,
  findQuery,
  openQuery,
  optionsInUse,
  queryErrors,
  queryToSave,
  resetQuery as resetIn,
  runQuery as runIn,
  runSpan,
  scriptProblems,
  selectResult,
  switchEditorMode,
  withResultSort,
  writeResult,
  type RunTarget,
} from './query-state';

const CURSOR: RunTarget = { start: 0, end: 0 };
const typeOf = (name: string) => (name === 'recent' ? ('view' as const) : ('collection' as const));
const runQuery = (query: TabQuery, target: RunTarget = CURSOR) =>
  runIn(query, 'users', target, typeOf);
const resetQuery = (query: TabQuery) => resetIn(query, 'users');

const tab = (draft: Partial<Query> = {}, overrides: Partial<TabQuery> = {}): TabQuery => ({
  editorMode: 'fields',
  pipeline: emptyPipeline,
  draft: { ...emptyQuery, ...draft },
  script: '',
  applied: noQuery,
  results: [],
  activeResult: 0,
  resultSource: null,
  record: null,
  runId: 0,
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
        resultSource: null,
        record: {
          mode: 'fields',
          query: {
            filter: '{ a: 1 }',
            projection: '{ a: 1 }',
            sort: '{ b: -1, "2": 1 }',
            skip: 5,
            limit: 7,
          },
        },
        runId: 1,
      },
    });
  });

  it('keeps nothing in history for an empty query', () => {
    expect(runQuery(tab())).toMatchObject({ ok: true, update: { record: null } });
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

  it('counts runs, so the same query run again fetches fresh results', () => {
    const shown = tab({ filter: '{ a: 1 }' }, { runId: 4 });
    expect(runQuery(shown)).toMatchObject({ ok: true, update: { runId: 5 } });
  });
});

/** A result tab that was shown before; its contents do not matter here. */
const noView: ResultView = {
  collection: 'users',
  type: 'collection',
  label: 'users.find()',
  text: 'db.users.find()',
  run: 'find',
  applied: noQuery,
  sort: [],
  skip: 0,
  previousSkips: [],
  record: { mode: 'script', script: 'db.users.find()' },
};

describe('explainQuery', () => {
  const explain = (query: TabQuery, target: RunTarget = CURSOR) =>
    explainQuery(query, 'users', target, 'executionStats', typeOf);
  const script = (text: string, overrides: Partial<TabQuery> = {}) =>
    tab({}, { editorMode: 'script', script: text, ...overrides });

  it('opens a Fields query as a find with its plan beside it', () => {
    const result = explain(tab({ filter: '{ a: 1 }', sort: '{ b: -1 }', limit: 5 }));
    expect(result).toMatchObject({
      ok: true,
      update: {
        activeResult: 1,
        results: [
          { run: 'find', text: 'db.users.find({ a: 1 })\n  .sort({ b: -1 })\n  .limit(5)' },
          {
            run: 'script',
            text: 'db.users.find({ a: 1 })\n  .sort({ b: -1 })\n  .limit(5)\n  .explain("executionStats")',
          },
        ],
      },
    });
    // The run count stays, so results already fetched are kept.
    expect(result.ok && 'runId' in result.update).toBe(false);
  });

  it('refuses a Fields query that does not parse, opening the options where the fault is', () => {
    expect(explain(tab({ sort: '{ b: ' }))).toMatchObject({ ok: false, openOptions: true });
    expect(explain(tab({ filter: '{ a: ' }))).toMatchObject({ ok: false, openOptions: false });
  });

  it('explains the script query at the cursor in a new result tab beside the others', () => {
    const shown = script('db.orders.aggregate([{ $match: { a: 1 } }])', {
      results: [{ ...noView, label: 'kept', text: 'db.users.find()' }],
    });
    expect(explain(shown)).toMatchObject({
      ok: true,
      update: {
        activeResult: 1,
        results: [
          { label: 'kept' },
          {
            run: 'script',
            collection: 'orders',
            text: 'db.orders.aggregate([{ $match: { a: 1 } }])\n  .explain("executionStats")',
          },
        ],
      },
    });
  });

  it('runs a statement already explained as written', () => {
    const text = 'db.users.explain("queryPlanner").count({ a: 1 })';
    expect(explain(script(text))).toMatchObject({
      ok: true,
      update: { results: [{ run: 'script', text }] },
    });
  });

  it('refuses what cannot take .explain(), and more than one query', () => {
    for (const text of [
      'db.users.countDocuments({})',
      'db.users.find().count()',
      'db.aggregate([{ $documents: [] }])',
    ]) {
      expect(explain(script(text))).toMatchObject({ ok: false });
    }
    expect(explain(script('db.users.find()\ndb.users.find()'), 'all')).toMatchObject({
      ok: false,
    });
    expect(explain(script(''))).toMatchObject({ ok: false });
  });

  it('refuses once the result tabs are full', () => {
    const full = script('db.users.find()', {
      results: Array.from({ length: MAX_RESULTS }, () => noView),
    });
    expect(explain(full)).toMatchObject({ ok: false });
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
        record: null,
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
    'db.orders.find({ status: "A" })',
    '  .limit(3)',
    '',
    'find({ c: 3 })',
  ].join('\n');
  const at = (needle: string): { start: number; end: number } => {
    const offset = three.indexOf(needle);
    return { start: offset, end: offset };
  };

  it('shows a watch as a live list', () => {
    expect(
      runQuery(script('db.users.watch()\ndb.watch([], { fullDocument: "updateLookup" })'), 'all'),
    ).toMatchObject({
      ok: true,
      update: {
        results: [
          { run: 'watch' },
          { run: 'watch', label: 'db.watch([], { fullDocument: "updateLoo…' },
        ],
      },
    });
  });

  it('pages a find with cursor options, carrying its statement for main', () => {
    const text = 'db.users.find({ a: 1 }).hint({ a: 1 }).limit(5)';
    const result = runQuery(script(text));
    // Fields mode has no place for a hint, so the draft is left alone.
    expect(result.ok && 'draft' in result.update).toBe(false);
    expect(result).toMatchObject({
      ok: true,
      update: {
        results: [{ run: 'find', applied: { filter: '{ a: 1 }', limit: 5, script: text } }],
        applied: { filter: '{ a: 1 }', limit: 5, script: text },
      },
    });
  });

  it('pages an aggregate through its output, and counts one ending in itcount()', () => {
    const result = runQuery(
      script(
        'db.orders.aggregate([{ $match: { a: 1 } }])\ndb.aggregate([{ $documents: [{ a: 1 }] }]).itcount()',
      ),
      'all',
    );
    expect(result).toMatchObject({
      ok: true,
      update: {
        results: [
          { run: 'aggregate', collection: 'orders' },
          { run: 'script', collection: 'users' },
        ],
      },
    });
  });

  it('sends a pipeline that writes to the write dialog, alone', () => {
    const text = 'db.orders.aggregate([{ $match: {} }, { $out: "copy" }])';
    expect(runQuery(script(text))).toEqual({
      ok: true,
      update: {},
      write: { kind: 'pipeline', script: text, collection: 'orders' },
    });
    // With another statement it is refused before anything runs; on the database it writes too.
    expect(runQuery(script(`${text}\nfind({})`), 'all')).toMatchObject({ ok: false });
    expect(
      runQuery(script('db.aggregate([{ $documents: [] }, { $merge: { into: "x" } }])')),
    ).toMatchObject({ ok: true, write: { kind: 'pipeline' } });
  });

  it('sends a write method to the script write dialog, alone', () => {
    const text = 'db.orders.insertMany([{ a: 1 }, { a: 2 }])';
    expect(runQuery(script(text))).toEqual({
      ok: true,
      update: {},
      write: { kind: 'statement', script: text, collection: 'orders' },
    });
    // A bare write on the tab's collection, and a deprecated one.
    expect(runQuery(script('insert({ a: 1 })'))).toMatchObject({
      write: { kind: 'statement', collection: 'users' },
    });
    // With anything else, nothing runs.
    expect(runQuery(script(`find({})\n${text}`), 'all')).toMatchObject({
      ok: false,
      notice: expect.stringContaining('on its own') as string,
    });
  });

  it('shows what a write did in a result tab of its own, never run again', () => {
    const tab = script('db.orders.insertOne({ a: 1 })');
    const written = {
      operation: 'insertOne',
      target: { database: 'shop', collection: 'orders' },
      counts: { inserted: 1 },
      ids: ['{"$oid":"64b7f0f0f0f0f0f0f0f0f0f0"}'],
      moreIds: false,
    };
    const update = writeResult(
      tab,
      { kind: 'statement', script: 'db.orders.insertOne({ a: 1 })', collection: 'orders' },
      written,
      'users',
      () => 'collection',
    );
    expect(update).toMatchObject({
      activeResult: 0,
      runId: tab.runId + 1,
      results: [{ run: 'write', written, label: 'orders.insertOne({ a: 1 })' }],
    });
  });

  it('names a statement on the database as one', () => {
    expect(runQuery(script('db.runCommand({ ping: 1 })'))).toMatchObject({
      ok: true,
      update: { results: [{ label: 'db.runCommand({ ping: 1 })', run: 'script' }] },
    });
  });

  it('runs explains once through main, never as a write', () => {
    const result = runQuery(
      script(
        [
          'db.users.find({ a: 1 }).explain("executionStats")',
          'db.users.explain().count({ a: 1 })',
          'db.users.aggregate([{ $out: "copy" }]).explain()',
        ].join('\n'),
      ),
      'all',
    );
    expect(result).toMatchObject({
      ok: true,
      update: { results: [{ run: 'script' }, { run: 'script' }, { run: 'script' }] },
    });
    expect(result.ok && result.write).toBeUndefined();
  });

  it('runs a find ending in count() once through main', () => {
    expect(runQuery(script('db.users.find({ a: 1 }).count()'))).toMatchObject({
      ok: true,
      update: { results: [{ run: 'script', applied: { filter: '' } }] },
    });
  });

  it('runs other reads once through main, in their own result tabs', () => {
    const result = runQuery(
      script('db.orders.countDocuments({ a: 1 })\nfind({ b: 2 })\ndistinct("city")'),
      'all',
    );
    expect(result).toMatchObject({
      ok: true,
      update: {
        results: [
          { run: 'script', collection: 'orders', label: 'orders.countDocuments({ a: 1 })' },
          { run: 'find', collection: 'users', applied: { filter: '{ b: 2 }' } },
          { run: 'script', collection: 'users', text: 'distinct("city")' },
        ],
        // The statement shown first records its own history in main.
        resultSource: { collection: 'orders' },
        record: null,
        applied: noQuery,
      },
    });
  });

  it('carries a script to Fields only when it is a plain find', () => {
    // countDocuments is more than Fields holds: Fields shows its own query, the script stays.
    const counting = {
      ...script('db.users.countDocuments({ a: 1 })'),
      draft: tab({ filter: '{ b: 2 }' }).draft,
    };
    expect(switchEditorMode(counting, 'fields', 'users')).toEqual({ editorMode: 'fields' });
    expect(
      switchEditorMode(script('db.users.find({ a: 1 }).toArray()'), 'fields', 'users'),
    ).toMatchObject({ draft: { filter: '{ a: 1 }' } });
  });

  it('runs the one query of a script in a result tab named by its query', () => {
    const result = runQuery(script('db.users.find({ a: 1 }, { a: 1 }).sort({ a: -1 }).limit(3)'));
    expect(result).toEqual({
      ok: true,
      update: {
        draft: { filter: '{ a: 1 }', projection: '{ a: 1 }', sort: '{ a: -1 }', skip: 0, limit: 3 },
        applied: { filter: '{ a: 1 }', projection: '{ a: 1 }', skip: 0, limit: 3 },
        sort: [['a', -1]],
        skip: 0,
        previousSkips: [],
        resultSource: { collection: 'users', type: 'collection' },
        results: [
          {
            collection: 'users',
            type: 'collection',
            label: 'users.find({ a: 1 }, { a: 1 }).sort({ a…',
            text: 'db.users.find({ a: 1 }, { a: 1 }).sort({ a: -1 }).limit(3)',
            run: 'find',
            applied: { filter: '{ a: 1 }', projection: '{ a: 1 }', skip: 0, limit: 3 },
            sort: [['a', -1]],
            skip: 0,
            previousSkips: [],
            record: {
              mode: 'script',
              script: 'db.users.find({ a: 1 }, { a: 1 }).sort({ a: -1 }).limit(3)',
            },
          },
        ],
        record: {
          mode: 'script',
          script: 'db.users.find({ a: 1 }, { a: 1 }).sort({ a: -1 }).limit(3)',
        },
        activeResult: 0,
        runId: 1,
      },
    });
  });

  it('runs queries on other collections of the database, each with its type', () => {
    const result = runQuery(script('db.recent.find({ x: 1 })\nfind({})'), 'all');
    expect(
      result.ok &&
        result.update.results?.map(({ collection, type, label }) => ({ collection, type, label })),
    ).toEqual([
      { collection: 'recent', type: 'view', label: 'recent.find({ x: 1 })' },
      { collection: 'users', type: 'collection', label: 'users.find({})' },
    ]);
    expect(result).toMatchObject({
      ok: true,
      update: { resultSource: { collection: 'recent', type: 'view' } },
    });
    // The Fields draft follows a script only when it holds one query on the tab's collection.
    expect(result.ok && 'draft' in result.update).toBe(false);
    expect(runQuery(script('db.orders.find({})'))).toMatchObject({ ok: true });
    const other = runQuery(script('db.orders.find({})'));
    expect(other.ok && 'draft' in other.update).toBe(false);
  });

  it('names each result tab by its query on one line, shortened, with the whole query for hover', () => {
    const result = runQuery(script(three), 'all');
    expect(result.ok && result.update.results?.map((view) => [view.label, view.text])).toEqual([
      ['users.find({ a: 1 }).sort({ a: -1 })', 'db.users.find({ a: 1 }).sort({ a: -1 })'],
      ['orders.find({ status: "A" }) .limit(3)', 'db.orders.find({ status: "A" })\n  .limit(3)'],
      ['users.find({ c: 3 })', 'find({ c: 3 })'],
    ]);
  });

  it('runs the query at the cursor, or every query a selection touches', () => {
    expect(runQuery(script(three), at('.limit'))).toMatchObject({
      ok: true,
      update: {
        applied: { filter: '{ status: "A" }', limit: 3 },
        resultSource: { collection: 'orders' },
        results: [{ collection: 'orders' }],
      },
    });
    const selected = runQuery(script(three), {
      start: three.indexOf('a: 1'),
      end: three.indexOf('status'),
    });
    expect(selected.ok && selected.update.results?.map((view) => view.collection)).toEqual([
      'users',
      'orders',
    ]);
  });

  it('still runs a good query when another one is broken, but not Run All', () => {
    const broken = 'db.users.find({ a: 1 })\ndb.users.find({ b: })';
    expect(runQuery(script(broken), { start: 3, end: 3 })).toMatchObject({ ok: true });
    expect(runQuery(script(broken), 'all')).toEqual({
      ok: false,
      notice: 'The query was not run: fix the marked script first.',
    });
    expect(scriptProblems(broken)).toHaveLength(1);
  });

  it('says what a deprecated write runs as, struck through', () => {
    expect(scriptProblems('db.users.insert([{ a: 1 }])')).toEqual([
      expect.objectContaining({
        message: 'This method is deprecated; it runs as insertMany.',
        severity: 'warning',
        tag: 'deprecated',
      }),
    ]);
  });

  it('warns, without failing, on methods that run but are deprecated or have no effect', () => {
    const script = 'db.users.count({});\ndb.users.find({}).batchSize(10)';
    const problems = scriptProblems(script);
    expect(problems).toEqual([
      expect.objectContaining({ severity: 'warning', tag: 'deprecated' }),
      expect.objectContaining({ severity: 'warning', tag: 'unnecessary' }),
    ]);
    const [deprecated, noEffect] = problems;
    expect(
      script.slice(
        deprecated?.error.offset,
        (deprecated?.error.offset ?? 0) + (deprecated?.error.length ?? 0),
      ),
    ).toBe('count');
    expect(noEffect?.message).toMatch(/no effect/);
  });

  it('refuses too many queries and an empty script', () => {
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
    const update = selectResult(shown, 1);
    expect(update).toMatchObject({
      activeResult: 1,
      applied: { filter: '{ status: "A" }' },
      resultSource: { collection: 'orders' },
      skip: 0,
    });
    expect(update.results?.[0]).toMatchObject({ skip: 50, previousSkips: [0] });
  });

  it('closes result tabs, showing a neighbour, down to the last one', () => {
    const all = runQuery(script(three), 'all');
    if (!all.ok) throw new Error('expected a run');
    const shown = { ...script(three), ...all.update };
    const closed = closeResult(shown, 0);
    expect(closed).toMatchObject({ activeResult: 0, resultSource: { collection: 'orders' } });
    expect(closed.results?.map((view) => view.collection)).toEqual(['orders', 'users']);
    expect(closeResult(shown, 2)).toMatchObject({ activeResult: 0 });
    expect(closeResult(shown, 2)).not.toHaveProperty('resultSource');
    const one = { ...shown, results: shown.results.slice(0, 1) };
    expect(closeResult(one, 0)).toEqual({});
  });

  it('marks the query a cursor would run', () => {
    expect(runSpan(three, at('.limit'))).toEqual({
      start: three.indexOf('db.orders'),
      end: three.indexOf('\n\nfind'),
    });
    expect(runSpan('', { start: 0, end: 0 })).toBeUndefined();
  });

  it('switches from Fields to Script by writing the chain', () => {
    const fields = tab({ filter: '{ a: 1 }', limit: 5 });
    expect(switchEditorMode(fields, 'script', 'users')).toEqual({
      editorMode: 'script',
      script: 'db.users.find({ a: 1 })\n  .limit(5)',
    });
  });

  it('carries one plain find on the tab’s collection from Script to Fields', () => {
    expect(
      switchEditorMode(script('db.users.find({ a: 1 }).sort({ a: 1 })'), 'fields', 'users'),
    ).toEqual({
      editorMode: 'fields',
      draft: { filter: '{ a: 1 }', projection: '', sort: '{ a: 1 }', skip: 0, limit: 0 },
      optionsOpen: true,
    });
  });

  it('keeps each mode’s own query when a script is more than Fields holds', () => {
    // Several queries, a script that does not parse, another collection: never refused, never lost.
    for (const text of [three, 'db.users.find({ a: ', 'db.orders.find()']) {
      const scripted = { ...script(text), draft: tab({ filter: '{ kept: 1 }' }).draft };
      const toFields = switchEditorMode(scripted, 'fields', 'users');
      expect(toFields).toEqual({ editorMode: 'fields' });
      const inFields = { ...scripted, ...toFields };
      expect(inFields.draft.filter).toBe('{ kept: 1 }');
      // Editing Fields, then back to Script: the script is as typed.
      const edited = { ...inFields, draft: { ...inFields.draft, filter: '{ changed: 1 }' } };
      expect(switchEditorMode(edited, 'script', 'users')).toEqual({
        editorMode: 'script',
        script: text,
      });
    }
  });

  it('rewrites only the sort call of a one-query script on a header click', () => {
    const update = withResultSort(script('db.users.find({ a: 1 }) // mine\n  .limit(5)'), [
      ['b', -1],
    ]);
    expect(update.script).toBe('db.users.find({ a: 1 }) // mine\n  .limit(5)\n  .sort({ b: -1 })');
    // A script with errors, or several queries, stays as typed; the results still re-sort.
    expect(withResultSort(script('db.users.find({'), [['b', 1]])).not.toHaveProperty('script');
    const all = runQuery(script(three), 'all');
    if (!all.ok) throw new Error('expected a run');
    expect(withResultSort({ ...script(three), ...all.update }, [['b', 1]])).not.toHaveProperty(
      'script',
    );
  });

  it('resets to an empty script on the tab’s collection', () => {
    expect(resetQuery(script('db.orders.find({ a: 1 })'))).toMatchObject({
      script: 'db.users.find({})',
      results: [],
      resultSource: null,
    });
  });
});

describe('saving and opening queries', () => {
  const script = (text: string, overrides: Partial<TabQuery> = {}) =>
    tab({}, { editorMode: 'script', script: text, ...overrides });

  it('saves the Fields query, or the whole script with every query in it', () => {
    expect(queryToSave(tab({ filter: '{ a: 1 }' }))).toEqual({
      mode: 'fields',
      query: { ...emptyQuery, filter: '{ a: 1 }' },
    });
    expect(queryToSave(tab())).toBeNull();

    const text = 'db.users.find({ a: 1 })\n\ndb.orders.find({\n  b: 2\n})';
    expect(queryToSave(script(`\n${text}\n\n`))).toEqual({ mode: 'script', script: text });
    expect(queryToSave(script(' \n '))).toBeNull();
  });

  it('opens a saved script of several queries below the script', () => {
    const saved = 'db.users.find({ a: 1 })\ndb.orders.find({})';
    const opened = openQuery(script('find({ b: 2 })'), 'users', { mode: 'script', script: saved });
    expect(opened.update.script).toBe(`find({ b: 2 })\n\n${saved}`);
    expect(openQuery(tab(), 'users', { mode: 'script', script: saved }).update).toEqual({
      editorMode: 'script',
      script: saved,
    });
  });

  it('fills the fields with a Fields query, opening the options it uses', () => {
    const query = { ...emptyQuery, filter: '{ a: 1 }', limit: 5 };
    expect(openQuery(tab(), 'users', { mode: 'fields', query })).toEqual({
      update: { draft: query, optionsOpen: true },
    });
  });

  it('fills the fields with a script of one query on the tab’s collection', () => {
    expect(
      openQuery(tab(), 'users', { mode: 'script', script: 'db.users.find({ a: 1 })' }),
    ).toEqual({
      update: { draft: { ...emptyQuery, filter: '{ a: 1 }' }, optionsOpen: false },
    });
  });

  it('opens other scripts in Script mode, below the query typed in the fields', () => {
    const opened = openQuery(tab({ filter: '{ a: 1 }' }), 'users', {
      mode: 'script',
      script: 'db.orders.find({})',
    });
    expect(opened.update).toEqual({
      editorMode: 'script',
      script: 'db.users.find({ a: 1 })\n\ndb.orders.find({})',
    });
    expect(opened.cursor).toBe(opened.update.script?.length);
  });

  it('adds a query below the script, replacing an empty one', () => {
    const query = { ...emptyQuery, filter: '{ a: 1 }' };
    expect(
      openQuery(script('db.users.find({ b: 1 })\n\n'), 'users', { mode: 'fields', query }).update
        .script,
    ).toBe('db.users.find({ b: 1 })\n\ndb.users.find({ a: 1 })');
    expect(
      openQuery(script('db.users.find({})'), 'users', { mode: 'fields', query }).update.script,
    ).toBe('db.users.find({ a: 1 })');
  });

  it('puts the cursor where Run runs the query just added', () => {
    const tabState = script('db.users.find({ b: 1 })');
    const opened = openQuery(tabState, 'users', { mode: 'script', script: 'find({ c: 3 })' });
    const text = opened.update.script ?? '';
    const span = runSpan(text, { start: opened.cursor ?? 0, end: opened.cursor ?? 0 });
    expect(span && text.slice(span.start, span.end)).toBe('find({ c: 3 })');
  });
});
