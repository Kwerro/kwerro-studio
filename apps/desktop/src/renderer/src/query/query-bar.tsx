// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useState } from 'react';
import type { Query } from '@burrowly/shared';
import { Button, Input, cn } from '@burrowly/ui';
import { queryEditorModes, type QueryEditorMode } from '../browse/store';
import { t } from '../i18n';
import { QueryEditor } from './query-editor';
import {
  optionsInUse,
  queryErrors,
  scriptProblem,
  syntaxErrorText,
  type QueryTextPart,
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
  /** Switches the editor mode; false when refused (a script that does not parse). */
  onModeChange: (mode: QueryEditorMode) => boolean;
  onOptionsOpenChange: (open: boolean) => void;
  /** Runs the typed query; the bar only calls it when everything parses. */
  onRun: () => void;
  onStop: () => void;
  onReset: () => void;
}

const nonNegative = (value: string): number => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
};

/**
 * The query editor of a collection tab, in one of two modes. Fields mode
 * shows the filter, with the projection, sort, skip and limit in a row that
 * folds away. Script mode shows the whole query as one shell-style chain.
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
  onStop,
  onReset,
}: QueryBarProps) {
  const errors = useMemo(() => queryErrors(draft), [draft]);
  const problem = useMemo(
    () => (mode === 'script' ? scriptProblem(script, collection) : undefined),
    [mode, script, collection],
  );
  const [notice, setNotice] = useState<string | null>(null);

  const markerFor = (part: QueryTextPart) => {
    const error = errors[part];
    return error ? { error, message: syntaxErrorText(error, draft[part]) } : undefined;
  };

  const run = () => {
    if (mode === 'script') {
      if (problem) {
        setNotice(t('query.notRunScript'));
        return;
      }
    } else {
      const failing = (['filter', 'projection', 'sort'] as const).find((part) => errors[part]);
      if (failing) {
        setNotice(t('query.notRun', { part: t(`query.${failing}`).toLowerCase() }));
        if (failing !== 'filter') onOptionsOpenChange(true);
        return;
      }
    }
    setNotice(null);
    onRun();
  };

  const change = (update: Partial<Query>) => {
    setNotice(null);
    onDraftChange({ ...draft, ...update });
  };

  const switchMode = (next: QueryEditorMode) => {
    if (next === mode) return;
    setNotice(onModeChange(next) ? null : t('query.cannotSwitch'));
  };

  const inUse = optionsInUse(draft);
  const label = 'mt-1 w-20 shrink-0 text-xs font-medium text-muted';

  return (
    <div
      role="search"
      aria-label={t('query.label')}
      className="flex shrink-0 flex-col gap-2 border-b border-border px-4 py-2"
    >
      <div className="flex items-start gap-2">
        {mode === 'fields' ? (
          <>
            <span className={label}>{t('query.filter')}</span>
            <QueryEditor
              key="filter"
              className="flex-1"
              label={t('query.filter')}
              placeholder={t('query.filterPlaceholder')}
              value={draft.filter}
              onChange={(filter) => change({ filter })}
              onRun={run}
              error={markerFor('filter')}
            />
          </>
        ) : (
          <QueryEditor
            key="script"
            className="flex-1"
            label={t('query.script')}
            placeholder={t('query.scriptPlaceholder')}
            value={script}
            onChange={(text) => {
              setNotice(null);
              onScriptChange(text);
            }}
            onRun={run}
            error={problem}
            maxLines={14}
          />
        )}
        {running ? (
          <Button size="sm" variant="secondary" onClick={onStop}>
            {t('query.stop')}
          </Button>
        ) : (
          <Button size="sm" onClick={run}>
            {t('query.run')}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onReset}>
          {t('query.reset')}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div
          role="group"
          aria-label={t('query.mode')}
          className="flex rounded-md border border-border"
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
        {mode === 'fields' && (
          <button
            type="button"
            aria-expanded={optionsOpen}
            onClick={() => onOptionsOpenChange(!optionsOpen)}
            className="rounded px-1 text-xs text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-focus"
          >
            <span aria-hidden>{optionsOpen ? '▾ ' : '▸ '}</span>
            {!optionsOpen && inUse.length > 0
              ? t('query.optionsInUse', {
                  parts: inUse.map((part) => t(`query.${part}`)).join(', '),
                })
              : t('query.options')}
          </button>
        )}
      </div>
      {mode === 'fields' && optionsOpen && (
        <div className="grid grid-cols-[5rem_minmax(0,1fr)] items-start gap-2 md:grid-cols-[5rem_minmax(0,1fr)_3.5rem_minmax(0,1fr)]">
          <span className="mt-1 text-xs font-medium text-muted">{t('query.projection')}</span>
          <QueryEditor
            label={t('query.projection')}
            placeholder={t('query.projectionPlaceholder')}
            value={draft.projection}
            onChange={(projection) => change({ projection })}
            onRun={run}
            error={markerFor('projection')}
            maxLines={5}
          />
          <span className="mt-1 text-xs font-medium text-muted md:text-right">
            {t('query.sort')}
          </span>
          <QueryEditor
            label={t('query.sort')}
            placeholder={t('query.sortPlaceholder')}
            value={draft.sort}
            onChange={(sort) => change({ sort })}
            onRun={run}
            error={markerFor('sort')}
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
                if (event.key === 'Enter') run();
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
                if (event.key === 'Enter') run();
              }}
            />
          </label>
        </div>
      )}
      {notice && (
        <p role="alert" className="text-xs text-danger">
          {notice}
        </p>
      )}
    </div>
  );
}
