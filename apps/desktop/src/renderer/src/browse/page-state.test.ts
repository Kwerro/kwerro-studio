// SPDX-License-Identifier: GPL-3.0-or-later

import { emptyPipeline } from '../aggregate/pipeline-state';
import { describe, expect, it } from 'vitest';
import { emptyQuery } from '@burrowly/shared';
import {
  firstPage,
  hasMoreInWindow,
  nextPage,
  pageWindow,
  previousPage,
  shownRange,
  withPageSize,
  withSort,
} from './page-state';
import { noQuery, type TabQuery } from './store';

const query = (overrides: Partial<TabQuery> = {}): TabQuery => ({
  editorMode: 'fields',
  pipeline: emptyPipeline,
  draft: emptyQuery,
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

describe('page navigation', () => {
  it('moves forward by what was shown and back to where pages started', () => {
    let state = query();
    state = { ...state, ...nextPage(state, 50) };
    // A page cut short by large documents.
    state = { ...state, ...nextPage(state, 12) };
    expect(state).toMatchObject({ skip: 62, previousSkips: [0, 50] });
    state = { ...state, ...previousPage(state) };
    expect(state).toMatchObject({ skip: 50, previousSkips: [0] });
    state = { ...state, ...previousPage(state) };
    expect(state).toMatchObject({ skip: 0, previousSkips: [] });
  });

  it('steps back by a page size when there is no history', () => {
    expect(previousPage(query({ skip: 30 }))).toEqual({ skip: 0, previousSkips: [] });
    expect(previousPage(query({ skip: 120 }))).toEqual({ skip: 70, previousSkips: [] });
  });

  it('starts over for a new page size or sort', () => {
    const state = query({ skip: 100, previousSkips: [0, 50] });
    expect(firstPage()).toEqual({ skip: 0, previousSkips: [] });
    expect({ ...state, ...withPageSize(250) }).toMatchObject({ pageSize: 250, skip: 0 });
    expect({ ...state, ...withSort([['name', -1]]) }).toMatchObject({
      sort: [['name', -1]],
      skip: 0,
      previousSkips: [],
    });
  });

  it('describes the shown range', () => {
    expect(shownRange(query({ skip: 50 }), 50)).toEqual({ from: 51, to: 100 });
    expect(shownRange(query(), 0)).toEqual({ from: 0, to: 0 });
  });
});

describe('pageWindow', () => {
  it('pages from the start of the results without a query', () => {
    expect(pageWindow(query({ skip: 100 }))).toEqual({ skip: 100, limit: 50 });
  });

  it('starts at the query’s skip and stops at its limit', () => {
    const applied = { ...noQuery, skip: 10, limit: 120 };
    expect(pageWindow(query({ applied }))).toEqual({ skip: 10, limit: 50 });
    expect(pageWindow(query({ applied, skip: 100 }))).toEqual({ skip: 110, limit: 20 });
    expect(hasMoreInWindow(query({ applied, skip: 50 }), 50, true)).toBe(true);
    expect(hasMoreInWindow(query({ applied, skip: 100 }), 20, true)).toBe(false);
    expect(hasMoreInWindow(query(), 50, true)).toBe(true);
    expect(hasMoreInWindow(query(), 50, false)).toBe(false);
  });
});
