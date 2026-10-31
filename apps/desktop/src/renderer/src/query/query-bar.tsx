// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useState } from 'react';
import type { Query } from '@burrowly/shared';
import { Button, Input, cn } from '@burrowly/ui';
import { t } from '../i18n';
import { QueryEditor } from './query-editor';
import { optionsInUse, queryErrors, syntaxErrorText, type QueryTextPart } from './query-state';

export interface QueryBarProps {
  draft: Query;
  optionsOpen: boolean;
  running: boolean;
  onDraftChange: (draft: Query) => void;
  onOptionsOpenChange: (open: boolean) => void;
  /** Runs the typed query; the bar only calls it when every part parses. */
  onRun: () => void;
  onStop: () => void;
  onReset: () => void;
}

/**
 * Fields mode of the query editor: the filter always on show, and the
 * projection, sort, skip and limit in a row that folds away. Syntax errors
 * are underlined as you type; a query with errors is not run.
 */
export function QueryBar({
  draft,
  optionsOpen,
  running,
  onDraftChange,
  onOptionsOpenChange,
  onRun,
  onStop,
  onReset,
}: QueryBarProps) {
  const errors = useMemo(() => queryErrors(draft), [draft]);
  const [notice, setNotice] = useState<QueryTextPart | null>(null);

  const markerFor = (part: QueryTextPart) => {
    const error = errors[part];
    return error ? { error, message: syntaxErrorText(error, draft[part]) } : undefined;
  };

  const run = () => {
    const failing = (['filter', 'projection', 'sort'] as const).find((part) => errors[part]);
    if (failing) {
      setNotice(failing);
      if (failing !== 'filter') onOptionsOpenChange(true);
      return;
    }
    setNotice(null);
    onRun();
  };

  const change = (update: Partial<Query>) => {
    setNotice(null);
    onDraftChange({ ...draft, ...update });
  };

  const inUse = optionsInUse(draft);
  const count = (value: string): number => {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : 0;
  };

  return (
    <div
      role="search"
      aria-label={t('query.label')}
      className="flex shrink-0 flex-col gap-2 border-b border-border px-4 py-2"
    >
      <div className="flex items-start gap-2">
        <span className="mt-1 w-20 shrink-0 text-xs font-medium text-muted">
          {t('query.filter')}
        </span>
        <QueryEditor
          className="flex-1"
          label={t('query.filter')}
          placeholder={t('query.filterPlaceholder')}
          value={draft.filter}
          onChange={(filter) => change({ filter })}
          onRun={run}
          error={markerFor('filter')}
        />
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
      <button
        type="button"
        aria-expanded={optionsOpen}
        onClick={() => onOptionsOpenChange(!optionsOpen)}
        className="self-start rounded px-1 text-xs text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-focus"
      >
        <span aria-hidden>{optionsOpen ? '▾ ' : '▸ '}</span>
        {!optionsOpen && inUse.length > 0
          ? t('query.optionsInUse', { parts: inUse.map((part) => t(`query.${part}`)).join(', ') })
          : t('query.options')}
      </button>
      {optionsOpen && (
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
              onChange={(event) => change({ skip: count(event.target.value) })}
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
              onChange={(event) => change({ limit: count(event.target.value) })}
              onKeyDown={(event) => {
                if (event.key === 'Enter') run();
              }}
            />
          </label>
        </div>
      )}
      {notice && (
        <p role="alert" className={cn('text-xs text-danger')}>
          {t('query.notRun', { part: t(`query.${notice}`).toLowerCase() })}
        </p>
      )}
    </div>
  );
}
