// SPDX-License-Identifier: GPL-3.0-or-later

import {
  parseQueryDocument,
  parseQueryScripts,
  parseQuerySort,
  queryScriptText,
  sortText,
  statementsAt,
  withScriptSort,
  type QueryScript,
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
import type { AppliedQuery, ResultView, TabQuery } from '../browse/store';

/** The parts of a query typed as text, each in its own editor. */
export const queryTextParts = ['filter', 'projection', 'sort'] as const;
export type QueryTextPart = (typeof queryTextParts)[number];

export type QueryErrors = Partial<Record<QueryTextPart, QuerySyntaxError>>;

/** The most queries one run shows side by side. */
export const MAX_RESULTS = 20;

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

/** A query in a script that names another collection than the tab's. */
function otherCollection(statement: QueryScript, collection: string): EditorProblem | undefined {
  const named = statement.collection;
  if (!named || named.name === collection) return undefined;
  return {
    error: { code: 'notAQueryScript', offset: named.offset, length: named.length },
    message: t('query.otherCollection', { collection, name: named.name }),
  };
}

/** Everything wrong in a script: syntax errors, and queries on another collection. */
export function scriptProblems(script: string, collection: string): EditorProblem[] {
  const { statements, errors } = parseQueryScripts(script);
  return [
    ...errors.map((error) => ({ error, message: syntaxErrorText(error, script) })),
    ...statements.flatMap((statement) => otherCollection(statement, collection) ?? []),
  ];
}

/** Where to run in a script: what is selected (or the cursor), or every query. */
export type RunTarget = { start: number; end: number } | 'all';

export type RunResult =
  { ok: true; update: Partial<TabQuery> } | { ok: false; notice: string; openOptions?: boolean };

/** A query of a script as a result to show; `line` labels it. */
function resultView(statement: QueryScript, script: string): ResultView {
  const sort = parseQuerySort(statement.sort);
  const { filter, projection, skip, limit } = statement;
  return {
    line: script.slice(0, statement.start).split('\n').length,
    applied: { filter, projection, skip, limit },
    sort: sort.ok ? sort.value : [],
    skip: 0,
    previousSkips: [],
  };
}

/** The tab fields that show one result. */
function showing(view: ResultView): Partial<TabQuery> {
  const { applied, sort, skip, previousSkips } = view;
  return { applied, sort, skip, previousSkips };
}

/**
 * Running the typed query. In Fields mode the draft becomes the applied
 * query. In Script mode, the query at the cursor runs, or every query the
 * selection touches, or every query with 'all'; several queries give one
 * result each, shown side by side. Paging starts again at the top.
 * Refused, with what to fix, when anything to run does not parse.
 */
export function runQuery(tab: TabQuery, collection: string, target: RunTarget): RunResult {
  if (tab.editorMode === 'fields') {
    const errors = queryErrors(tab.draft);
    const failing = queryTextParts.find((part) => errors[part]);
    const sort = parseQuerySort(tab.draft.sort);
    if (failing || !sort.ok) {
      const part = failing ?? 'sort';
      return {
        ok: false,
        notice: t('query.notRun', { part: t(`query.${part}`).toLowerCase() }),
        openOptions: part !== 'filter',
      };
    }
    const { filter, projection, skip, limit } = tab.draft;
    return {
      ok: true,
      update: {
        applied: { filter, projection, skip, limit },
        sort: sort.value,
        ...firstPage(),
        results: [],
        activeResult: 0,
      },
    };
  }

  const { statements, errors } = parseQueryScripts(tab.script);
  if (target === 'all' && errors.length > 0) return { ok: false, notice: t('query.notRunScript') };
  const chosen = target === 'all' ? statements : statementsAt(statements, target);
  if (chosen.length === 0) {
    return {
      ok: false,
      notice: t(errors.length > 0 ? 'query.notRunScript' : 'query.nothingToRun'),
    };
  }
  if (chosen.length > MAX_RESULTS) {
    return { ok: false, notice: t('query.tooManyQueries', { max: String(MAX_RESULTS) }) };
  }
  if (chosen.some((statement) => otherCollection(statement, collection))) {
    return { ok: false, notice: t('query.notRunScript') };
  }
  const views = chosen.map((statement) => resultView(statement, tab.script));
  const [first] = views;
  if (!first) return { ok: false, notice: t('query.nothingToRun') };
  if (views.length === 1) {
    const [statement] = chosen;
    const draft: Query | undefined =
      statement && statements.length === 1
        ? {
            filter: statement.filter,
            projection: statement.projection,
            sort: statement.sort,
            skip: statement.skip,
            limit: statement.limit,
          }
        : undefined;
    return {
      ok: true,
      update: { ...showing(first), ...(draft && { draft }), results: [], activeResult: 0 },
    };
  }
  return { ok: true, update: { ...showing(first), results: views, activeResult: 0 } };
}

/** Shows another of several results, keeping where the one shown was paged to. */
export function selectResult(tab: TabQuery, index: number): Partial<TabQuery> {
  const next = tab.results[index];
  if (!next || index === tab.activeResult) return {};
  const results = tab.results.map((view, i) =>
    i === tab.activeResult
      ? {
          ...view,
          applied: tab.applied,
          sort: tab.sort,
          skip: tab.skip,
          previousSkips: tab.previousSkips,
        }
      : view,
  );
  return { results, activeResult: index, ...showing(next) };
}

export type SwitchResult = { ok: true; update: Partial<TabQuery> } | { ok: false; notice: string };

/**
 * Switching the editor mode. Fields → Script writes the chain from the
 * fields. Script → Fields puts each part of the script's query in its field;
 * it is refused, with the reason, when the script does not parse or holds
 * several queries, so nothing typed is lost.
 */
export function switchEditorMode(
  tab: TabQuery,
  mode: 'fields' | 'script',
  collection: string,
): SwitchResult {
  if (mode === tab.editorMode) return { ok: true, update: {} };
  if (mode === 'script') {
    return {
      ok: true,
      update: { editorMode: 'script', script: queryScriptText(tab.draft, collection) },
    };
  }
  const { statements, errors } = parseQueryScripts(tab.script);
  const [statement] = statements;
  if (errors.length > 0 || (statement && otherCollection(statement, collection))) {
    return { ok: false, notice: t('query.cannotSwitch') };
  }
  if (statements.length > 1) {
    return {
      ok: false,
      notice: t('query.cannotSwitchMany', { count: String(statements.length) }),
    };
  }
  const draft: Query = statement
    ? {
        filter: statement.filter,
        projection: statement.projection,
        sort: statement.sort,
        skip: statement.skip,
        limit: statement.limit,
      }
    : emptyQuery;
  const usesOptions =
    draft.projection !== '' || draft.sort !== '' || draft.skip > 0 || draft.limit > 0;
  return {
    ok: true,
    update: { editorMode: 'fields', draft, optionsOpen: tab.optionsOpen || usesOptions },
  };
}

/** Whether running would show exactly what is shown now (so only a refresh is needed). */
export function isSameRun(tab: TabQuery, update: Partial<TabQuery>): boolean {
  return (
    tab.results.length === 0 &&
    (update.results?.length ?? 0) === 0 &&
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
    results: [],
    activeResult: 0,
    optionsOpen: tab.optionsOpen,
  };
}

/**
 * A header click or a cleared sort chip: the results re-sort, and the sort
 * field shows it. In Script mode only the script's `.sort(…)` call changes,
 * and only in a script of one query; otherwise the script is left as typed.
 */
export function withResultSort(tab: TabQuery, sort: Sort): Partial<TabQuery> {
  const script =
    tab.editorMode === 'script' && tab.results.length === 0
      ? withScriptSort(tab.script, sort)
      : undefined;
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

/** The span of the query a selection would run, for highlighting it; undefined for none. */
export function runSpan(
  script: string,
  selection: { start: number; end: number },
): { start: number; end: number } | undefined {
  const { statements } = parseQueryScripts(script);
  const chosen = statementsAt(statements, selection);
  const first = chosen[0];
  const last = chosen.at(-1);
  return first && last ? { start: first.start, end: last.end } : undefined;
}
