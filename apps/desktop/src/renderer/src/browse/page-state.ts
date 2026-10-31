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

/**
 * The skip and limit to fetch the page with. The query's own skip and limit
 * mark out a window of results, and pages move within it: the last page of
 * a limited query is cut short at the limit.
 */
export function pageWindow(query: TabQuery): { skip: number; limit: number } {
  const { applied } = query;
  const remaining = applied.limit > 0 ? applied.limit - query.skip : Number.POSITIVE_INFINITY;
  return {
    skip: applied.skip + query.skip,
    limit: Math.max(1, Math.min(query.pageSize, remaining)),
  };
}

/** Whether another page follows within the query's limit. */
export function hasMoreInWindow(query: TabQuery, shown: number, hasMore: boolean): boolean {
  return hasMore && (query.applied.limit === 0 || query.skip + shown < query.applied.limit);
}

/** The 1-based range of documents shown, e.g. 51–100. */
export function shownRange(query: TabQuery, shown: number): { from: number; to: number } {
  return { from: shown === 0 ? 0 : query.skip + 1, to: query.skip + shown };
}

/**
 * The sort after clicking a column header: ascending, then descending, then
 * off. A plain click sorts by that field alone; with `additive` (Shift-click)
 * the field is added to, changed in or removed from the current sort.
 */
export function cycleSort(sort: Sort, field: string, additive: boolean): Sort {
  const current = sort.find(([name]) => name === field)?.[1];
  const next = current === undefined ? 1 : current === 1 ? -1 : undefined;
  if (!additive) return next === undefined ? [] : [[field, next]];
  if (next === undefined) return sort.filter(([name]) => name !== field);
  if (current === undefined) return [...sort, [field, next]];
  return sort.map(([name, direction]) => (name === field ? [name, next] : [name, direction]));
}
