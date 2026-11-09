// SPDX-License-Identifier: GPL-3.0-or-later

import {
  isPlainFind,
  isWriteOperation,
  mentionsWriteStage,
  parseQueryDocument,
  parseQueryScripts,
  parseQuerySort,
  parseScriptStatement,
  queryScriptText,
  sortText,
  statementsAt,
  withScriptSort,
  type QueryScript,
  type QuerySyntaxError,
  type ScriptOperation,
  type ScriptStatement,
} from '@burrowly/core';
import {
  emptyQuery,
  type CollectionType,
  type CountQuery,
  type ExplainVerbosity,
  type FindQuery,
  type Query,
  type QueryText,
  type ScriptWriteRunResponse,
  type Sort,
} from '@burrowly/shared';
import { firstPage } from '../browse/page-state';
import { t } from '../i18n';
import { noQuery, type AppliedQuery, type ResultView, type TabQuery } from '../browse/store';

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
  /** Where it is: a syntax error, or the span of a warning. */
  error: Pick<QuerySyntaxError, 'offset' | 'length'>;
  message: string;
  /** A warning runs anyway: a deprecated method, or one with no effect here. Errors by default. */
  severity?: 'warning';
  /** Shown struck through (deprecated) or faded (no effect). */
  tag?: 'deprecated' | 'unnecessary';
}

/** How long a result tab's name may be before it is shortened. */
const LABEL_MAX_LENGTH = 40;

/** The collection a statement of a script reads: the one it names, else the tab's. */
function collectionOf(statement: QueryScript | ScriptStatement, tabCollection: string): string {
  return statement.collection?.name ?? tabCollection;
}

/** A statement's query when Fields mode could hold it: a find with no other options. */
function fieldsQuery(statement: ScriptStatement | undefined): QueryScript | undefined {
  return statement && isPlainFind(statement) ? statement.query : undefined;
}

/** Everything wrong in a script: its syntax errors, and warnings on methods that run anyway. */
export function scriptProblems(script: string): EditorProblem[] {
  const { statements, errors } = parseQueryScripts(script);
  const warnings = statements.flatMap((statement) =>
    statement.hints.map((hint): EditorProblem => ({
      error: { offset: hint.offset, length: hint.length },
      message: t(
        `script.hint.${hint.code}`,
        hint.runsAs === undefined ? undefined : { runsAs: hint.runsAs },
      ),
      severity: 'warning',
      tag: hint.code === 'noEffect' ? 'unnecessary' : 'deprecated',
    })),
  );
  return [
    ...errors.map((error) => ({ error, message: syntaxErrorText(error, script) })),
    ...warnings,
  ];
}

/** Where to run in a script: what is selected (or the cursor), or every query. */
export type RunTarget = { start: number; end: number } | 'all';

/** A pipeline that writes, to run only through the write dialog, after confirming. */
export interface ScriptWrite {
  /**
   * A pipeline ending in `$out` or `$merge` (the pipeline write dialog), or
   * a write method such as `insertMany(…)` (the script write dialog).
   */
  kind: 'pipeline' | 'statement';
  /** The statement as written. */
  script: string;
  /** The collection it runs on. */
  collection: string;
}

export type RunResult =
  | { ok: true; update: Partial<TabQuery>; write?: ScriptWrite }
  | { ok: false; notice: string; openOptions?: boolean };

/** Whether a collection of the tab's database is a view or time-series (they count differently). */
export type CollectionTypeOf = (collection: string) => CollectionType;

/**
 * Statements main runs through `script:run`, beside plain finds, which page
 * through `browse:find`. More join as their slices land.
 */
const SCRIPT_RUNS = new Set<ScriptOperation>([
  'findOne',
  'countDocuments',
  'count',
  'estimatedDocumentCount',
  'distinct',
  'getIndexes',
  'getIndexKeys',
  'stats',
  'dataSize',
  'storageSize',
  'totalIndexSize',
  'totalSize',
  'isCapped',
  'latencyStats',
  'getShardDistribution',
  'getSearchIndexes',
  'db.getCollectionNames',
  'db.getCollectionInfos',
  'db.stats',
  'db.version',
  'db.serverStatus',
  'db.hostInfo',
  'db.getProfilingStatus',
  'db.currentOp',
  'db.getUsers',
  'db.getUser',
  'db.getRoles',
  'db.getRole',
  'db.runCommand',
  'db.adminCommand',
]);

/** A find with cursor options but no ending: it pages like a plain find, carrying its statement. */
function isPagedFind(statement: ScriptStatement): boolean {
  return statement.operation === 'find' && !statement.ending && !statement.explain;
}

const isAggregate = (statement: ScriptStatement): boolean =>
  statement.operation === 'aggregate' || statement.operation === 'db.aggregate';

/** An aggregate without an ending: it pages through its output. */
function isPagedAggregate(statement: ScriptStatement): boolean {
  return isAggregate(statement) && !statement.ending && !statement.explain;
}

/** Whether a statement's pipeline writes (`$out`, `$merge`, anywhere in it). */
function writesPipeline(statement: ScriptStatement): boolean {
  const pipeline = statement.args.pipeline?.value;
  return isAggregate(statement) && pipeline !== undefined && mentionsWriteStage(pipeline);
}

const isWatch = (statement: ScriptStatement): boolean =>
  statement.operation === 'watch' || statement.operation === 'db.watch';

/** Whether a statement can be run from a script yet. */
function isRunnable(statement: ScriptStatement): boolean {
  if (statement.operation === 'find' || isAggregate(statement) || isWatch(statement)) return true;
  // The parser allows explain only on what can be explained (count, distinct).
  return SCRIPT_RUNS.has(statement.operation) && !statement.ending;
}

/**
 * A statement of a script as a result tab: named by its statement on one
 * line, shortened (`orders.find({ status: "A" })`), with the whole
 * statement for hover. A plain find pages through its documents; any other
 * statement is run once by main.
 */
function resultView(
  statement: ScriptStatement,
  script: string,
  tabCollection: string,
  typeOf: CollectionTypeOf,
): ResultView {
  const query = isPagedFind(statement) ? statement.query : undefined;
  const sort = parseQuerySort(query?.sort ?? '');
  const { filter, projection, skip, limit } = query ?? noQuery;
  const text = script.slice(statement.start, statement.end);
  // Options Fields mode has no place for travel with the statement, which main reads them from.
  const options = query && !isPlainFind(statement) ? { script: text } : {};
  const collection = collectionOf(statement, tabCollection);
  const oneLine = text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^db\s*\.\s*/, '');
  // A statement on the database keeps its `db.`; one on the tab's collection gets its name.
  const named = statement.operation.startsWith('db.')
    ? `db.${oneLine}`
    : statement.collection
      ? oneLine
      : `${collection}.${oneLine}`;
  const label =
    named.length > LABEL_MAX_LENGTH ? `${named.slice(0, LABEL_MAX_LENGTH - 1)}…` : named;
  return {
    collection,
    type: typeOf(collection),
    label,
    text,
    run: query
      ? 'find'
      : isPagedAggregate(statement)
        ? 'aggregate'
        : isWatch(statement)
          ? 'watch'
          : 'script',
    applied: { filter, projection, skip, limit, ...options },
    sort: sort.ok ? sort.value : [],
    skip: 0,
    previousSkips: [],
    record: { mode: 'script', script: text },
  };
}

/** The tab fields that show one result. A statement main runs once records its own history. */
function showing(view: ResultView): Partial<TabQuery> {
  const { applied, sort, skip, previousSkips, collection, type, record } = view;
  return {
    applied,
    sort,
    skip,
    previousSkips,
    resultSource: { collection, type },
    record: view.run === 'find' ? record : null,
  };
}

/** Why a Fields query cannot run, with the part to fix; undefined when it can. */
function fieldsRefusal(draft: Query): Extract<RunResult, { ok: false }> | undefined {
  const errors = queryErrors(draft);
  const failing = queryTextParts.find((part) => errors[part]);
  const sort = parseQuerySort(draft.sort);
  if (!failing && sort.ok) return undefined;
  const part = failing ?? 'sort';
  return {
    ok: false,
    notice: t('query.notRun', { part: t(`query.${part}`).toLowerCase() }),
    openOptions: part !== 'filter',
  };
}

/** Methods whose chain may end in `.explain(…)`. */
const EXPLAINED_IN_CHAIN = new Set<ScriptOperation>(['find', 'aggregate']);

/**
 * Explaining the typed query instead of running it, through Script mode's
 * `.explain(verbosity)`. In Fields mode the find opens as a result tab with
 * its plan beside it, so its documents are a click away. In Script mode the
 * query at the cursor (one only) is explained in a new result tab beside the
 * others: a find or aggregate gets `.explain(…)`, one already explained runs
 * as written, and anything else is refused with how to write it.
 */
export function explainQuery(
  tab: TabQuery,
  collection: string,
  target: RunTarget,
  verbosity: ExplainVerbosity,
  typeOf: CollectionTypeOf = () => 'collection',
): RunResult {
  const explained = (text: string) => `${text}\n  .explain(${JSON.stringify(verbosity)})`;
  const viewOf = (text: string): ResultView | undefined => {
    const [statement] = parseQueryScripts(text).statements;
    return statement ? resultView(statement, text, collection, typeOf) : undefined;
  };
  if (tab.editorMode === 'fields') {
    const refused = fieldsRefusal(tab.draft);
    if (refused) return refused;
    const find = queryScriptText(tab.draft, collection);
    const findView = viewOf(find);
    const planView = viewOf(explained(find));
    if (!findView || !planView) return { ok: false, notice: t('query.nothingToRun') };
    return {
      ok: true,
      update: { ...showing(planView), results: [findView, planView], activeResult: 1 },
    };
  }
  const { statements, errors } = parseQueryScripts(tab.script);
  const chosen = target === 'all' ? statements : statementsAt(statements, target);
  const [statement] = chosen;
  if (chosen.length > 1) return { ok: false, notice: t('explain.oneAtATime') };
  if (!statement) {
    return {
      ok: false,
      notice: t(errors.length > 0 ? 'query.notRunScript' : 'query.nothingToRun'),
    };
  }
  const text = tab.script.slice(statement.start, statement.end);
  const canChain = EXPLAINED_IN_CHAIN.has(statement.operation) && !statement.ending;
  if (!statement.explain && !canChain) return { ok: false, notice: t('explain.notExplainable') };
  const view = viewOf(statement.explain ? text : explained(text));
  if (!view) return { ok: false, notice: t('explain.notExplainable') };
  const kept = savedResults(tab);
  if (kept.length >= MAX_RESULTS) {
    return { ok: false, notice: t('query.tooManyQueries', { max: String(MAX_RESULTS) }) };
  }
  return {
    ok: true,
    update: { ...showing(view), results: [...kept, view], activeResult: kept.length },
  };
}

/**
 * Running the typed query. In Fields mode the draft becomes the applied
 * query on the tab's collection. In Script mode, the query at the cursor
 * runs, or every query the selection touches, or every query with 'all',
 * each on the collection it names, each in its own result tab. Paging starts
 * again at the top. Refused, with what to fix, when anything to run does not
 * parse. Every run fetches fresh results, even of the same query.
 */
export function runQuery(
  tab: TabQuery,
  collection: string,
  target: RunTarget,
  typeOf: CollectionTypeOf = () => 'collection',
): RunResult {
  if (tab.editorMode === 'fields') {
    const refused = fieldsRefusal(tab.draft);
    if (refused) return refused;
    const sort = parseQuerySort(tab.draft.sort);
    if (!sort.ok) return { ok: false, notice: t('query.notRunScript') };
    const { filter, projection, skip, limit } = tab.draft;
    return {
      ok: true,
      update: {
        applied: { filter, projection, skip, limit },
        sort: sort.value,
        ...firstPage(),
        results: [],
        activeResult: 0,
        resultSource: null,
        record: isEmptyQuery(tab.draft) ? null : { mode: 'fields', query: tab.draft },
        runId: tab.runId + 1,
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
  // A write runs alone, through the dialog that previews it and asks first.
  const write = chosen.find((statement) => isWriteOperation(statement.operation));
  if (write) {
    if (chosen.length > 1) return { ok: false, notice: t('script.writeAlone') };
    return {
      ok: true,
      update: {},
      write: {
        kind: 'statement',
        script: tab.script.slice(write.start, write.end),
        collection: collectionOf(write, collection),
      },
    };
  }
  if (!chosen.every(isRunnable)) return { ok: false, notice: t('query.notRunnableYet') };
  // A pipeline that writes runs alone, through the write dialog that asks first.
  // An explain never writes: main refuses to explain a pipeline that would.
  const writing = chosen.find((statement) => writesPipeline(statement) && !statement.explain);
  if (writing) {
    if (chosen.length > 1 || writing.ending) {
      return { ok: false, notice: t('script.writeAlone') };
    }
    return {
      ok: true,
      update: {},
      write: {
        kind: 'pipeline',
        script: tab.script.slice(writing.start, writing.end),
        collection: collectionOf(writing, collection),
      },
    };
  }
  const views = chosen.map((statement) => resultView(statement, tab.script, collection, typeOf));
  const [first] = views;
  if (!first) return { ok: false, notice: t('query.nothingToRun') };
  // A script of one query on the tab's collection keeps the Fields draft in step.
  const only = statements.length === 1 ? fieldsQuery(statements[0]) : undefined;
  const draft: Query | undefined =
    only && collectionOf(only, collection) === collection
      ? {
          filter: only.filter,
          projection: only.projection,
          sort: only.sort,
          skip: only.skip,
          limit: only.limit,
        }
      : undefined;
  return {
    ok: true,
    update: {
      ...showing(first),
      ...(draft && { draft }),
      results: views,
      activeResult: 0,
      runId: tab.runId + 1,
    },
  };
}

/**
 * After a write ran: its summary in a result tab of its own, in place of
 * the results shown. The summary is kept, never fetched: showing it again
 * must not run the write again.
 */
export function writeResult(
  tab: TabQuery,
  write: ScriptWrite,
  written: ScriptWriteRunResponse,
  tabCollection: string,
  typeOf: CollectionTypeOf,
): Partial<TabQuery> {
  const parsed = parseScriptStatement(write.script);
  if (!parsed.ok) return {};
  const view: ResultView = {
    ...resultView(parsed.value, write.script, tabCollection, typeOf),
    run: 'write',
    written,
  };
  return { ...showing(view), results: [view], activeResult: 0, runId: tab.runId + 1 };
}

/** The shown result's state, saved back into its tab before another is shown. */
function savedResults(tab: TabQuery): ResultView[] {
  return tab.results.map((view, i) =>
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
}

/** Shows another result, keeping where the one shown was paged to. */
export function selectResult(tab: TabQuery, index: number): Partial<TabQuery> {
  const next = tab.results[index];
  if (!next || index === tab.activeResult) return {};
  return { results: savedResults(tab), activeResult: index, ...showing(next) };
}

/** Closes a result tab, showing its neighbour if it was shown. The last one stays. */
export function closeResult(tab: TabQuery, index: number): Partial<TabQuery> {
  if (tab.results.length <= 1 || !tab.results[index]) return {};
  const results = savedResults(tab).filter((_, i) => i !== index);
  if (index !== tab.activeResult) {
    return {
      results,
      activeResult: tab.activeResult > index ? tab.activeResult - 1 : tab.activeResult,
    };
  }
  const activeResult = Math.min(index, results.length - 1);
  const next = results[activeResult];
  return next ? { results, activeResult, ...showing(next) } : {};
}

export type SwitchResult = { ok: true; update: Partial<TabQuery> } | { ok: false; notice: string };

/**
 * Switching the editor mode. Fields → Script writes the chain from the
 * fields. Script → Fields puts each part of the script's query in its field;
 * it is refused, with the reason, when the script does not parse, holds
 * several queries, or queries another collection, so nothing typed is lost.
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
  if (errors.length > 0) return { ok: false, notice: t('query.cannotSwitch') };
  if (statements.length > 1) {
    return {
      ok: false,
      notice: t('query.cannotSwitchMany', { count: String(statements.length) }),
    };
  }
  const [first] = statements;
  const statement = first && fieldsQuery(first);
  if (first && !statement) return { ok: false, notice: t('query.cannotSwitchMethod') };
  if (statement && collectionOf(statement, collection) !== collection) {
    return {
      ok: false,
      notice: t('query.cannotSwitchOther', {
        collection,
        name: collectionOf(statement, collection),
      }),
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
  return {
    ok: true,
    update: { editorMode: 'fields', draft, optionsOpen: tab.optionsOpen || usesOptions(draft) },
  };
}

/** Clears the query: the tab's whole collection, unsorted, from the top. */
export function resetQuery(tab: TabQuery, collection: string): Partial<TabQuery> {
  return {
    draft: emptyQuery,
    script: tab.editorMode === 'script' ? queryScriptText(emptyQuery, collection) : '',
    applied: { filter: '', projection: '', skip: 0, limit: 0 },
    sort: [],
    ...firstPage(),
    results: [],
    activeResult: 0,
    resultSource: null,
    record: null,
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
    tab.editorMode === 'script' && tab.results.length <= 1
      ? withScriptSort(tab.script, sort)
      : undefined;
  return {
    sort,
    draft: { ...tab.draft, sort: sortText(sort) },
    ...(script !== undefined && { script }),
    ...firstPage(),
    // Re-sorting from a header is not a run to keep in history.
    record: null,
  };
}

const blank = (text: string): boolean => text.trim() === '';

/** Whether a Fields query selects everything, as shown: nothing worth keeping in history. */
export function isEmptyQuery(query: Query): boolean {
  return (
    blank(query.filter) &&
    blank(query.projection) &&
    blank(query.sort) &&
    query.skip === 0 &&
    query.limit === 0
  );
}

const usesOptions = (query: Query): boolean =>
  !blank(query.projection) || !blank(query.sort) || query.skip > 0 || query.limit > 0;

/**
 * What Save keeps: the Fields query, or in Script mode the whole script,
 * every query in it, as written. Null when there is nothing to save.
 */
export function queryToSave(tab: TabQuery): QueryText | null {
  if (tab.editorMode === 'fields') {
    return isEmptyQuery(tab.draft) ? null : { mode: 'fields', query: tab.draft };
  }
  const script = tab.script.trim();
  return script ? { mode: 'script', script } : null;
}

/** The result of opening a query from history or the saved list. */
export interface OpenedQuery {
  update: Partial<TabQuery>;
  /** Where to put the cursor in the script: on the query just added. */
  cursor?: number;
}

/**
 * Opening a query from history or the saved list into the editor, without
 * running it. In Fields mode a Fields query, or a script of one query on
 * the tab's collection, fills the fields. Anything else goes to Script mode,
 * added below the queries already there (an empty script is replaced), so
 * nothing typed is lost.
 */
export function openQuery(tab: TabQuery, collection: string, query: QueryText): OpenedQuery {
  if (tab.editorMode === 'fields') {
    const draft = query.mode === 'fields' ? query.query : singleQueryOn(query.script, collection);
    if (draft) {
      return { update: { draft, optionsOpen: tab.optionsOpen || usesOptions(draft) } };
    }
  }
  const text = query.mode === 'script' ? query.script : queryScriptText(query.query, collection);
  const current = tab.editorMode === 'script' ? tab.script : queryScriptText(tab.draft, collection);
  const keep = current.trim() !== '' && current.trim() !== queryScriptText(emptyQuery, collection);
  const script = keep ? `${current.trimEnd()}\n\n${text}` : text;
  return { update: { editorMode: 'script', script }, cursor: script.length };
}

/** The Fields query of a script holding one query on the collection; undefined otherwise. */
function singleQueryOn(script: string, collection: string): Query | undefined {
  const { statements, errors } = parseQueryScripts(script);
  const only = statements.length === 1 ? fieldsQuery(statements[0]) : undefined;
  if (errors.length > 0 || !only) return undefined;
  if (collectionOf(only, collection) !== collection) return undefined;
  const { filter, projection, sort, skip, limit } = only;
  return { filter, projection, sort, skip, limit };
}

/** The applied query as `browse:find` takes it; undefined when it changes nothing. */
export function findQuery(applied: AppliedQuery): FindQuery | undefined {
  const script = applied.script ? { script: applied.script } : {};
  return blank(applied.filter) && blank(applied.projection) && !applied.script
    ? undefined
    : { filter: applied.filter, projection: applied.projection, ...script };
}

/** The applied query as `browse:count` takes it; undefined when it changes nothing. */
export function countQuery(applied: AppliedQuery): CountQuery | undefined {
  const script = applied.script ? { script: applied.script } : {};
  return blank(applied.filter) && applied.skip === 0 && applied.limit === 0 && !applied.script
    ? undefined
    : { filter: applied.filter, skip: applied.skip, limit: applied.limit, ...script };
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
