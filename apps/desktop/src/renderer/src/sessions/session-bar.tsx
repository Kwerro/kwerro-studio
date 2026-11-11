// SPDX-License-Identifier: GPL-3.0-or-later

import { Button } from '@burrowly/ui';
import { t } from '../i18n';
import { useSettings } from '../settings/queries';
import { useSessionDialogs } from './session-dialogs';
import { useSessionsUi } from './session-state';

/**
 * The session open, in the sidebar: its name opens the picker. Says so when
 * the session is not being saved.
 */
export function SessionBar() {
  const current = useSessionsUi((ui) => ui.current);
  const saveError = useSessionsUi((ui) => ui.saveError);
  const keeps = useSettings().sessions.keep;
  if (!current) return null;
  return (
    <div className="flex min-w-0 items-center gap-2 px-4 pb-2 text-xs">
      <span className="shrink-0 text-muted">{t('sessions.bar.label')}</span>
      <Button
        size="sm"
        variant="ghost"
        className="min-w-0 truncate"
        aria-label={t('sessions.bar.open', { name: current.name })}
        onClick={() => useSessionDialogs.getState().showPicker()}
        data-testid="session-name"
      >
        {current.name}
      </Button>
      {!keeps ? (
        <span className="shrink-0 text-muted" title={t('sessions.bar.notKeptDetail')}>
          {t('sessions.bar.notKept')}
          <span className="sr-only">{t('sessions.bar.notKeptDetail')}</span>
        </span>
      ) : (
        saveError && (
          <span role="status" className="shrink-0 text-warning" title={saveError}>
            {t('sessions.bar.notSaved')}
            <span className="sr-only">
              {t('sessions.bar.notSavedDetail', { message: saveError })}
            </span>
          </span>
        )
      )}
    </div>
  );
}
