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
  resetQuery,
  runQuery,
  withResultSort,
} from './query-state';

const tab = (draft: Partial<Query> = {}, overrides: Partial<TabQuery> = {}): TabQuery => ({
  draft: { ...emptyQuery, ...draft },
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
