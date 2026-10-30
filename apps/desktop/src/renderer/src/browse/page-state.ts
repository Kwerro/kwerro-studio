// SPDX-License-Identifier: GPL-3.0-or-later

import type { Sort } from '@burrowly/shared';
import type { TabQuery } from './store';

/*
 * Page navigation as pure updates of a tab's query. Pages may hold fewer
 * documents than the page size (large documents end a page early), so the
 * next page starts after what was actually shown, and "previous" goes back
 * to where the earlier page really started.
 */

export function nextPage(query: TabQuery, shown: number): Partial<TabQuery> {
  return { skip: query.skip + shown, previousSkips: [...query.previousSkips, query.skip] };
}

export function previousPage(query: TabQuery): Partial<TabQuery> {
  const previousSkips = query.previousSkips.slice(0, -1);
  const skip = query.previousSkips.at(-1) ?? Math.max(0, query.skip - query.pageSize);
  return { skip, previousSkips };
}

export function firstPage(): Partial<TabQuery> {
  return { skip: 0, previousSkips: [] };
}

/** A new page size or sort shows a different list, so it starts from the top. */
export function withPageSize(pageSize: number): Partial<TabQuery> {
  return { pageSize, ...firstPage() };
}

export function withSort(sort: Sort): Partial<TabQuery> {
  return { sort, ...firstPage() };
}

/** The 1-based range of documents shown, e.g. 51–100. */
export function shownRange(query: TabQuery, shown: number): { from: number; to: number } {
  return { from: shown === 0 ? 0 : query.skip + 1, to: query.skip + shown };
}
