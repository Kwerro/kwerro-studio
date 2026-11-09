// SPDX-License-Identifier: GPL-3.0-or-later

import type { EJsonMode } from '@burrowly/core';
import { cn } from '@burrowly/ui';
import { t } from '../i18n';
import { documentViews, type DocumentView } from './store';

/** Tree, table or JSON: how a page of documents is shown. */
export function ViewSwitch({
  view,
  onChange,
}: {
  view: DocumentView;
  onChange: (view: DocumentView) => void;
}) {
  return (
    <div
      role="group"
      aria-label={t('view.label')}
      className="flex rounded-md border border-control-border"
    >
      {documentViews.map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={view === option}
          onClick={() => onChange(option)}
          className={cn(
            'px-2 py-0.5 text-xs first:rounded-l-md last:rounded-r-md focus-visible:outline-2 focus-visible:outline-focus',
            view === option ? 'bg-hover font-semibold' : 'text-muted hover:text-text',
          )}
        >
          {t(`view.${option}`)}
        </button>
      ))}
    </div>
  );
}

/** Relaxed or canonical Extended JSON, for the JSON view. */
export function JsonModeSwitch({
  mode,
  onChange,
}: {
  mode: EJsonMode;
  onChange: (mode: EJsonMode) => void;
}) {
  return (
    <div
      role="group"
      aria-label={t('json.format')}
      className="flex rounded-md border border-control-border"
    >
      {(['relaxed', 'canonical'] as const).map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={mode === option}
          onClick={() => onChange(option)}
          className={cn(
            'px-2 py-0.5 text-xs first:rounded-l-md last:rounded-r-md focus-visible:outline-2 focus-visible:outline-focus',
            mode === option ? 'bg-hover font-semibold' : 'text-muted hover:text-text',
          )}
        >
          {t(`json.${option}`)}
        </button>
      ))}
    </div>
  );
}
