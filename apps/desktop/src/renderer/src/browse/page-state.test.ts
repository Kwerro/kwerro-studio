// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  firstPage,
  nextPage,
  previousPage,
  shownRange,
  withPageSize,
  withSort,
} from './page-state';
import type { TabQuery } from './store';

const query = (overrides: Partial<TabQuery> = {}): TabQuery => ({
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
