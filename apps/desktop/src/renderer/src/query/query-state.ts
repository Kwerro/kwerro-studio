// SPDX-License-Identifier: GPL-3.0-or-later

import {
  parseQueryDocument,
  parseQueryScript,
  parseQuerySort,
  queryScriptText,
  sortText,
  withScriptSort,
  type QuerySyntaxError,
} from '@burrowly/core';
import {
  emptyQuery,
  type CountQuery,
  type FindQuery,
  type Query,
  type Sort,
} from '@burrowly/shared';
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

/** A problem to underline in an editor, with its explanation. */
export interface EditorProblem {
  error: QuerySyntaxError;
  message: string;
}

/**
 * What is wrong with a Script-mode query, if anything: a syntax error, or a
 * script that names another collection than the tab's.
 */
export function scriptProblem(script: string, collection: string): EditorProblem | undefined {
  const parsed = parseQueryScript(script);
  if (!parsed.ok) return { error: parsed.error, message: syntaxErrorText(parsed.error, script) };
  const named = parsed.value.collection;
  if (named && named.name !== collection) {
    return {
      error: { code: 'notAQueryScript', offset: named.offset, length: named.length },
      message: t('query.otherCollection', { collection, name: named.name }),
    };
  }
  return undefined;
}

/** The query a script holds, as Fields mode shows it; undefined when it has a problem. */
function scriptQuery(script: string, collection: string): Query | undefined {
  const parsed = parseQueryScript(script);
  if (!parsed.ok || scriptProblem(script, collection)) return undefined;
  const { filter, projection, sort, skip, limit } = parsed.value;
  return { filter, projection, sort, skip, limit };
}

export type RunResult =
  | { ok: true; update: Partial<TabQuery> }
  | { ok: false; errors: QueryErrors; script?: EditorProblem };

/**
 * Running the typed query: its filter, projection, skip and limit become the
 * applied query, its sort the sort pairs, and paging starts again at the top.
 * In Script mode the script is read first, and the Fields draft follows it.
 * Refused, with the errors, when anything does not parse.
 */
export function runQuery(tab: TabQuery, collection: string): RunResult {
  let draft = tab.draft;
  if (tab.editorMode === 'script') {
    const problem = scriptProblem(tab.script, collection);
    const query = scriptQuery(tab.script, collection);
    if (problem || !query) return { ok: false, errors: {}, ...(problem && { script: problem }) };
    draft = query;
  }
  const errors = queryErrors(draft);
  const sort = parseQuerySort(draft.sort);
  if (!sort.ok || Object.keys(errors).length > 0) return { ok: false, errors };
  const { filter, projection, skip, limit } = draft;
  return {
    ok: true,
    update: {
      ...(tab.editorMode === 'script' && { draft }),
      applied: { filter, projection, skip, limit },
      sort: sort.value,
      ...firstPage(),
    },
  };
}

/**
 * Switching the editor mode. Fields → Script writes the chain from the
 * fields; Script → Fields reads the script and is refused (undefined) when it
 * does not parse, so nothing typed is lost.
 */
export function switchEditorMode(
  tab: TabQuery,
  mode: 'fields' | 'script',
  collection: string,
): Partial<TabQuery> | undefined {
  if (mode === tab.editorMode) return {};
  if (mode === 'script') {
    return { editorMode: 'script', script: queryScriptText(tab.draft, collection) };
  }
  const draft = scriptQuery(tab.script, collection);
  if (!draft) return undefined;
  const usesOptions =
    draft.projection !== '' || draft.sort !== '' || draft.skip > 0 || draft.limit > 0;
  return { editorMode: 'fields', draft, optionsOpen: tab.optionsOpen || usesOptions };
}

/** Whether running would show exactly what is shown now (so only a refresh is needed). */
export function isSameRun(tab: TabQuery, update: Partial<TabQuery>): boolean {
  return (
    JSON.stringify([update.applied, update.sort]) === JSON.stringify([tab.applied, tab.sort]) &&
    tab.skip === 0
  );
}

/** Clears the query: the whole collection, unsorted, from the top. */
export function resetQuery(tab: TabQuery, collection: string): Partial<TabQuery> {
  return {
    draft: emptyQuery,
    script: tab.editorMode === 'script' ? queryScriptText(emptyQuery, collection) : '',
    applied: { filter: '', projection: '', skip: 0, limit: 0 },
    sort: [],
    ...firstPage(),
    optionsOpen: tab.optionsOpen,
  };
}

/**
 * A header click or a cleared sort chip: the results re-sort, and the sort
 * field shows it. In Script mode only the script's `.sort(…)` call changes;
 * a script that does not parse is left as typed.
 */
export function withResultSort(tab: TabQuery, sort: Sort): Partial<TabQuery> {
  const script = tab.editorMode === 'script' ? withScriptSort(tab.script, sort) : undefined;
  return {
    sort,
    draft: { ...tab.draft, sort: sortText(sort) },
    ...(script !== undefined && { script }),
    ...firstPage(),
  };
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
