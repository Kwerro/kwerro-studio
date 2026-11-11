// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { SessionStartup } from '@burrowly/shared';
import { Checkbox, ConfirmDialog, RadioGroup } from '@burrowly/ui';
import { t } from '../i18n';
import { sessionsKey } from '../sessions/session-queries';
import { useSessionsUi } from '../sessions/session-state';
import { useChangeSettings, useSettings } from './queries';

/**
 * Whether sessions are kept, and what start-up shows. Turning sessions off
 * offers to delete those kept; the session open stays open, unsaved.
 */
export function SessionSection() {
  const settings = useSettings();
  const change = useChangeSettings();
  const queryClient = useQueryClient();
  const [kept, setKept] = useState<string[] | null>(null);

  const turnOff = async () => {
    change.mutate({ sessions: { keep: false } });
    const { sessions } = await window.burrowly.sessions.list();
    if (sessions.length > 0) setKept(sessions.map((session) => session.id));
  };

  return (
    <>
      <Checkbox
        label={t('settings.sessions.keep')}
        hint={t('settings.sessions.keepHint')}
        checked={settings.sessions.keep}
        onChange={(event) => {
          if (event.target.checked) change.mutate({ sessions: { keep: true } });
          else void turnOff().catch(() => undefined);
        }}
      />
      <RadioGroup<SessionStartup>
        legend={t('settings.sessions.startup')}
        value={settings.sessions.startup}
        options={[
          { value: 'picker', label: t('settings.sessions.startup.picker') },
          { value: 'last', label: t('settings.sessions.startup.last') },
          { value: 'new', label: t('settings.sessions.startup.new') },
        ]}
        onChange={(startup) => change.mutate({ sessions: { startup } })}
      />
      <p className="text-xs text-muted">{t('settings.sessions.startupHint')}</p>
      <ConfirmDialog
        open={kept !== null}
        onOpenChange={(open) => !open && setKept(null)}
        title={t('settings.sessions.offTitle')}
        description={t('settings.sessions.offBody', { count: String(kept?.length ?? 0) })}
        confirmLabel={t('settings.sessions.offDelete')}
        cancelLabel={t('settings.sessions.offKeep')}
        destructive
        onConfirm={() => {
          const ids = kept ?? [];
          setKept(null);
          void Promise.all(ids.map((id) => window.burrowly.sessions.delete({ id })))
            .catch(() => undefined)
            .finally(() => {
              // The session open stays open; it is simply not saved any more.
              const current = useSessionsUi.getState().current;
              if (current && ids.includes(current.id)) useSessionsUi.setState({ saveError: null });
              void queryClient.invalidateQueries({ queryKey: sessionsKey });
            });
        }}
      />
    </>
  );
}
