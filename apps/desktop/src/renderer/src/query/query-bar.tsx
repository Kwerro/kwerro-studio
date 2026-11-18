// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useState } from 'react';
import type {
  CollectionRef,
  ExplainVerbosity,
  Query,
  QueryText,
  SchemaField,
} from '@burrowly/shared';
import { Button, Input, cn } from '@burrowly/ui';
import { queryEditorModes, type QueryEditorMode } from '../browse/store';
import { t } from '../i18n';
import type { CompletionSource } from './completion-registry';
import { ExplainButton } from './explain-button';
import { QueryHistoryButton, QueryLibrary } from './query-library';
import { QueryEditor, type TextRange } from './query-editor';
import {
  optionsInUse,
  queryErrors,
  runSpan,
  scriptProblems,
  syntaxErrorText,
  type QueryTextPart,
  type RunTarget,
} from './query-state';

export interface QueryBarProps {
  /** The tab's collection: a script must name this one, if it names any. */
  collection: string;
  mode: QueryEditorMode;
  draft: Query;
  script: string;
  optionsOpen: boolean;
  running: boolean;
  onDraftChange: (draft: Query) => void;
  onScriptChange: (script: string) => void;
  /** Switches the editor mode; returns why it was refused, or null. */
  onModeChange: (mode: QueryEditorMode) => string | null;
  onOptionsOpenChange: (open: boolean) => void;
  /** Runs what the target selects; returns why nothing ran, or null. */
  onRun: (target: RunTarget) => string | null;
  /** Explains what the target selects instead of running it; returns why not, or null. */
  onExplain: (target: RunTarget, verbosity: ExplainVerbosity) => string | null;
  onStop: () => void;
  onReset: () => void;
  /** Known fields for autocomplete, and how many documents they were sampled from (0: the page). */
  fields: SchemaField[];
  sampled: number;
  /** Collections of the tab's database, and the fields of any of them, for scripts. */
  collections: string[];
  fieldsFor: CompletionSource['fieldsFor'];
  /** Any editor got focus: the time to sample the collection's fields. */
  onEditorFocus: () => void;
  /** Where history and saved queries are kept: the tab's collection. */
  library: CollectionRef;
  /** What Save keeps: the Fields query or the whole script; null for nothing. */
  queryToSave: () => QueryText | null;
  /** Puts a query from history or the saved list in the editor; returns where the script cursor goes. */
  onOpenQuery: (query: QueryText) => number | undefined;
  /** The script editor's height as dragged; null grows it with its text. */
  scriptHeight?: number | null;
}

const nonNegative = (value: string): number => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
};

const modifierKey = navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl';

/**
 * The query editor of a collection tab, in one of two modes. Fields mode
 * shows the filter, with the projection, sort, skip and limit in a row that
 * folds away. Script mode shows queries as shell-style chains: Run takes the
 * query at the cursor (or every query selected), Run All takes them all.
 * Syntax errors are underlined as you type; a query with errors is not run.
 */
export function QueryBar({
  collection,
  mode,
  draft,
  script,
  optionsOpen,
  running,
  onDraftChange,
  onScriptChange,
  onModeChange,
  onOptionsOpenChange,
  onRun,
  onExplain,
  onStop,
  onReset,
  fields,
  sampled,
  collections,
  fieldsFor,
  onEditorFocus,
  library,
  queryToSave,
  onOpenQuery,
  scriptHeight = null,
}: QueryBarProps) {
  const sources = useMemo(() => {
    const source = (kind: CompletionSource['kind']): CompletionSource => ({
      kind,
      collection,
      fields,
      sampled,
      collections,
      ...(fieldsFor && { fieldsFor }),
    });
    return {
      filter: source('filter'),
      projection: source('projection'),
      sort: source('sort'),
      script: source('script'),
    };
  }, [collection, fields, sampled, collections, fieldsFor]);
  const errors = useMemo(() => queryErrors(draft), [draft]);
  const problems = useMemo(() => (mode === 'script' ? scriptProblems(script) : []), [mode, script]);
  const [notice, setNotice] = useState<string | null>(null);
  // Where the cursor was last in the script, for the Run button.
  const [selection, setSelection] = useState<TextRange>({ start: 0, end: 0 });
  // A new object each time, so opening the same query twice moves the cursor again.
  const [cursor, setCursor] = useState<{ offset: number }>();
  const highlight = useMemo(
    () => (mode === 'script' ? runSpan(script, selection) : undefined),
    [mode, script, selection],
  );

  const markersFor = (part: QueryTextPart) => {
    const error = errors[part];
    return error ? [{ error, message: syntaxErrorText(error, draft[part]) }] : undefined;
  };

  const run = (target: RunTarget) => setNotice(onRun(target));
  const [verbosity, setVerbosity] = useState<ExplainVerbosity>('executionStats');
  const explain = (target: RunTarget) => setNotice(onExplain(target, verbosity));

  const change = (update: Partial<Query>) => {
    setNotice(null);
    onDraftChange({ ...draft, ...update });
  };

  const switchMode = (next: QueryEditorMode) => {
    if (next !== mode) setNotice(onModeChange(next));
  };

  const inUse = optionsInUse(draft);
  const openQuery = (query: QueryText) => {
    setNotice(null);
    const offset = onOpenQuery(query);
    if (offset !== undefined) setCursor({ offset });
  };
  const fieldRun = () => run({ start: 0, end: 0 });
  const fieldExplain = () => explain({ start: 0, end: 0 });

  return (
    <div
      role="search"
      aria-label={t('query.label')}
      className="flex shrink-0 flex-col gap-2 border-b border-border px-4 py-2"
    >
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {mode === 'fields' ? (
            <div className="flex items-start gap-2">
              <span className="mt-0.5 flex w-20 shrink-0 items-center justify-between gap-1">
                <span className="text-xs font-medium text-muted">{t('query.filter')}</span>
                <QueryHistoryButton target={library} onOpen={openQuery} />
              </span>
              <QueryEditor
                key="filter"
                className="flex-1"
                label={t('query.filter')}
                autoBraces
                completion={sources.filter}
                onFocus={onEditorFocus}
                placeholder={t('query.filterPlaceholder')}
                value={draft.filter}
                onChange={(filter) => change({ filter })}
                onRun={fieldRun}
                onExplain={fieldExplain}
                problems={markersFor('filter')}
              />
            </div>
          ) : (
            <div className="flex items-start gap-2">
              <span className="mt-0.5 shrink-0">
                <QueryHistoryButton target={library} onOpen={openQuery} />
              </span>
              <QueryEditor
                search
                key="script"
                className="flex-1"
                label={t('query.script')}
                completion={sources.script}
                onFocus={onEditorFocus}
                placeholder={t('query.scriptPlaceholder')}
                value={script}
                onChange={(text) => {
                  setNotice(null);
                  onScriptChange(text);
                }}
                onRun={run}
                onRunAll={() => run('all')}
                onExplain={explain}
                onSelectionChange={setSelection}
                problems={problems}
                highlight={highlight}
                cursor={cursor}
                minLines={8}
                maxLines={24}
                height={scriptHeight}
                lineNumbers
              />
            </div>
          )}
          {mode === 'fields' && (
            <div className="pl-22">
              <button
                type="button"
                aria-expanded={optionsOpen}
                onClick={() => onOptionsOpenChange(!optionsOpen)}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-sm text-muted hover:bg-hover hover:text-text focus-visible:outline-2 focus-visible:outline-focus"
              >
                <svg
                  aria-hidden
                  viewBox="0 0 16 16"
                  className={cn('size-3.5 transition-transform', optionsOpen && 'rotate-90')}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M6 3.5 10.5 8 6 12.5" />
                </svg>
                {!optionsOpen && inUse.length > 0
                  ? t('query.optionsInUse', {
                      parts: inUse.map((part) => t(`query.${part}`)).join(', '),
                    })
                  : t('query.options')}
              </button>
            </div>
          )}
          {mode === 'fields' && optionsOpen && (
            <div className="grid grid-cols-[5rem_minmax(0,1fr)] items-start gap-2 md:grid-cols-[5rem_minmax(0,1fr)_3.5rem_minmax(0,1fr)]">
              <span className="mt-1 text-xs font-medium text-muted">{t('query.projection')}</span>
              <QueryEditor
                label={t('query.projection')}
                autoBraces
                completion={sources.projection}
                onFocus={onEditorFocus}
                placeholder={t('query.projectionPlaceholder')}
                value={draft.projection}
                onChange={(projection) => change({ projection })}
                onRun={fieldRun}
                onExplain={fieldExplain}
                problems={markersFor('projection')}
                maxLines={5}
              />
              <span className="mt-1 text-xs font-medium text-muted md:text-right">
                {t('query.sort')}
              </span>
              <QueryEditor
                label={t('query.sort')}
                autoBraces
                completion={sources.sort}
                onFocus={onEditorFocus}
                placeholder={t('query.sortPlaceholder')}
                value={draft.sort}
                onChange={(sort) => change({ sort })}
                onRun={fieldRun}
                onExplain={fieldExplain}
                problems={markersFor('sort')}
                maxLines={5}
              />
              <label className="contents">
                <span className="mt-1.5 text-xs font-medium text-muted">{t('query.skip')}</span>
                <Input
                  type="number"
                  min={0}
                  inputMode="numeric"
                  className="h-7! w-32 font-mono text-xs"
                  value={draft.skip === 0 ? '' : draft.skip}
                  placeholder="0"
                  onChange={(event) => change({ skip: nonNegative(event.target.value) })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') fieldRun();
                  }}
                />
              </label>
              <label className="contents">
                <span className="mt-1.5 text-xs font-medium text-muted md:text-right">
                  {t('query.limit')}
                </span>
                <Input
                  type="number"
                  min={0}
                  inputMode="numeric"
                  className="h-7! w-32 font-mono text-xs"
                  value={draft.limit === 0 ? '' : draft.limit}
                  placeholder={t('query.limitNone')}
                  onChange={(event) => change({ limit: nonNegative(event.target.value) })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') fieldRun();
                  }}
                />
              </label>
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-col gap-2">
          {running ? (
            <Button size="sm" variant="secondary" onClick={onStop}>
              {t('query.stop')}
            </Button>
          ) : (
            <Button size="sm" onClick={() => (mode === 'script' ? run(selection) : fieldRun())}>
              {t('query.run')}
            </Button>
          )}
          {mode === 'script' && !running && (
            <Button size="sm" variant="secondary" onClick={() => run('all')}>
              {t('query.runAll')}
            </Button>
          )}
          {!running && (
            <ExplainButton
              verbosity={verbosity}
              onVerbosityChange={setVerbosity}
              onExplain={() => (mode === 'script' ? explain(selection) : fieldExplain())}
            />
          )}
          <Button size="sm" variant="ghost" onClick={onReset}>
            {t('query.reset')}
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div
          role="group"
          aria-label={t('query.mode')}
          className="flex rounded-md border border-control-border"
        >
          {queryEditorModes.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={mode === option}
              onClick={() => switchMode(option)}
              className={cn(
                'px-2 py-0.5 text-xs first:rounded-l-md last:rounded-r-md focus-visible:outline-2 focus-visible:outline-focus',
                mode === option ? 'bg-hover font-semibold' : 'text-muted hover:text-text',
              )}
            >
              {t(`query.mode.${option}`)}
            </button>
          ))}
        </div>
        {mode === 'script' && (
          <p className="text-xs text-muted">{t('query.runHint', { mod: modifierKey })}</p>
        )}
        <QueryLibrary
          target={library}
          toSave={queryToSave}
          onOpen={openQuery}
          onNotice={setNotice}
        />
      </div>
      {notice && (
        <p role="alert" className="text-xs text-danger">
          {notice}
        </p>
      )}
    </div>
  );
}
