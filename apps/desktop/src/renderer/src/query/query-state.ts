// SPDX-License-Identifier: GPL-3.0-or-later

import {
  parseQueryDocument,
  parseQuerySort,
  sortText,
  type QuerySyntaxError,
} from '@burrowly/core';
import type { CountQuery, FindQuery, Query, Sort } from '@burrowly/shared';
import { firstPage } from '../browse/page-state';
import { t } from '../i18n';
import type { AppliedQuery, TabQuery } from '../browse/store';

/** The parts of a query typed as text, each in its own editor. */
export const queryTextParts = ['filter', 'projection', 'sort'] as const;
export type QueryTextPart = (typeof queryTextParts)[number];

export type QueryErrors = Partial<Record<QueryTextPart, QuerySyntaxError>>;

/** Syntax errors in the query as typed, by part; empty when every part parses. */
export function queryErrors(draft: Query): QueryErrors {
  const errors: QueryErrors = {};
  const filter = parseQueryDocument(draft.filter);
  if (!filter.ok) errors.filter = filter.error;
  const projection = parseQueryDocument(draft.projection);
  if (!projection.ok) errors.projection = projection.error;
  const sort = parseQuerySort(draft.sort);
  if (!sort.ok) errors.sort = sort.error;
  return errors;
}

export type RunResult =
  { ok: true; update: Partial<TabQuery> } | { ok: false; errors: QueryErrors };

/**
 * Running the typed query: its filter, projection, skip and limit become the
 * applied query, its sort the sort pairs, and paging starts again at the top.
 * Refused, with the errors, when any part does not parse.
 */
export function runQuery(tab: TabQuery): RunResult {
  const errors = queryErrors(tab.draft);
  const sort = parseQuerySort(tab.draft.sort);
  if (!sort.ok || Object.keys(errors).length > 0) return { ok: false, errors };
  const { filter, projection, skip, limit } = tab.draft;
  return {
    ok: true,
    update: { applied: { filter, projection, skip, limit }, sort: sort.value, ...firstPage() },
  };
}

/** Whether running would show exactly what is shown now (so only a refresh is needed). */
export function isSameRun(tab: TabQuery, update: Partial<TabQuery>): boolean {
  return (
    JSON.stringify([update.applied, update.sort]) === JSON.stringify([tab.applied, tab.sort]) &&
    tab.skip === 0
  );
}

/** Clears the query: the whole collection, unsorted, from the top. */
export function resetQuery(tab: TabQuery): Partial<TabQuery> {
  return {
    draft: { filter: '', projection: '', sort: '', skip: 0, limit: 0 },
    applied: { filter: '', projection: '', skip: 0, limit: 0 },
    sort: [],
    ...firstPage(),
    optionsOpen: tab.optionsOpen,
  };
}

/** A header click or a cleared sort chip: the results re-sort, and the sort field shows it. */
export function withResultSort(tab: TabQuery, sort: Sort): Partial<TabQuery> {
  return { sort, draft: { ...tab.draft, sort: sortText(sort) }, ...firstPage() };
}

const blank = (text: string): boolean => text.trim() === '';

/** The applied query as `browse:find` takes it; undefined when it changes nothing. */
export function findQuery(applied: AppliedQuery): FindQuery | undefined {
  return blank(applied.filter) && blank(applied.projection)
    ? undefined
    : { filter: applied.filter, projection: applied.projection };
}

/** The applied query as `browse:count` takes it; undefined when it changes nothing. */
export function countQuery(applied: AppliedQuery): CountQuery | undefined {
  return blank(applied.filter) && applied.skip === 0 && applied.limit === 0
    ? undefined
    : { filter: applied.filter, skip: applied.skip, limit: applied.limit };
}

/** Which optional parts the typed query uses, for the folded Options summary. */
export function optionsInUse(draft: Query): ('projection' | 'sort' | 'skip' | 'limit')[] {
  const used: ('projection' | 'sort' | 'skip' | 'limit')[] = [];
  if (!blank(draft.projection)) used.push('projection');
  if (!blank(draft.sort)) used.push('sort');
  if (draft.skip > 0) used.push('skip');
  if (draft.limit > 0) used.push('limit');
  return used;
}

/** The explanation for a syntax error, quoting at most a short piece of the user's own text. */
export function syntaxErrorText(error: QuerySyntaxError, text: string): string {
  const piece = text.slice(error.offset, error.offset + Math.max(error.length, 1));
  const quoted = piece.length > 40 ? `${piece.slice(0, 39)}…` : piece;
  return t(`query.error.${error.code}`, { text: quoted || '…' });
}
