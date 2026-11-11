// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { SESSION_NAME_MAX_LENGTH } from '@burrowly/shared';
import { Button, ConfirmDialog, Dialog, Field, Input } from '@burrowly/ui';
import { useCommand } from '../commands/registry';
import { errorMessage } from '../error-message';
import { t } from '../i18n';
import {
  confirmLeaving,
  leaveSession,
  useSessionDialogs,
  type SessionRef,
} from './session-dialogs';
import { nameProblem } from './session-names';
import { SessionPicker } from './session-picker';
import { sessionsKey } from './session-queries';
import { deleteSession, renameSession, startNewSession, useSessionsUi } from './session-state';
import type { SessionListResponse } from '@burrowly/shared';

/** The session commands and their dialogs; mounted once, beside the app. */
export function SessionUi() {
  const current = useSessionsUi((ui) => ui.current);
  const { showPicker, rename, confirmDelete } = useSessionDialogs.getState();
  useCommand('session.new', () =>
    leaveSession(() => void startNewSession().catch(() => undefined)),
  );
  useCommand('session.open', () => showPicker());
  useCommand('session.rename', () => current && rename(current), current !== null);
  useCommand('session.delete', () => current && confirmDelete(current), current !== null);
  return (
    <>
      <SessionPicker />
      <RenameDialog />
      <DeleteDialog />
      <LeaveDialog />
    </>
  );
}

function RenameDialog() {
  const renaming = useSessionDialogs((state) => state.renaming);
  const close = () => useSessionDialogs.getState().rename(null);
  return (
    <Dialog
      open={renaming !== null}
      onOpenChange={(open) => !open && close()}
      title={t('sessions.rename.title')}
    >
      {renaming && <RenameForm key={renaming.id} session={renaming} onDone={close} />}
    </Dialog>
  );
}

function RenameForm({ session, onDone }: { session: SessionRef; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(session.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sessions = queryClient.getQueryData<SessionListResponse>(sessionsKey)?.sessions ?? [];
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const problem = nameProblem(name, session.id, sessions);
        if (problem) {
          setError(t(problem));
          return;
        }
        setBusy(true);
        void renameSession(session.id, name)
          .then(() => {
            void queryClient.invalidateQueries({ queryKey: sessionsKey });
            onDone();
          })
          .catch((cause: unknown) => setError(errorMessage(cause)))
          .finally(() => setBusy(false));
      }}
    >
      <Field label={t('sessions.rename.name')} error={error ?? undefined}>
        {(control) => (
          <Input
            {...control}
            autoFocus
            maxLength={SESSION_NAME_MAX_LENGTH}
            value={name}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
          />
        )}
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onDone}>
          {t('sessions.rename.cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {t('sessions.rename.save')}
        </Button>
      </div>
    </form>
  );
}

function DeleteDialog() {
  const queryClient = useQueryClient();
  const deleting = useSessionDialogs((state) => state.deleting);
  const close = () => useSessionDialogs.getState().confirmDelete(null);
  return (
    <ConfirmDialog
      open={deleting !== null}
      onOpenChange={(open) => !open && close()}
      title={t('sessions.delete.title', { name: deleting?.name ?? '' })}
      description={t('sessions.delete.body')}
      confirmLabel={t('sessions.delete.confirm')}
      cancelLabel={t('sessions.delete.cancel')}
      destructive
      onConfirm={() => {
        if (!deleting) return;
        const { id } = deleting;
        const open = useSessionsUi.getState().current?.id === id;
        const remove = () =>
          void deleteSession(id)
            .catch(() => undefined)
            .finally(() => void queryClient.invalidateQueries({ queryKey: sessionsKey }));
        // Deleting the session open closes its tabs: ask first about unsaved changes.
        if (open) leaveSession(remove);
        else remove();
      }}
    />
  );
}

function LeaveDialog() {
  const leaving = useSessionDialogs((state) => state.leaving);
  return (
    <ConfirmDialog
      open={leaving !== null}
      onOpenChange={(open) => !open && useSessionDialogs.getState().setLeaving(null)}
      title={t('sessions.leave.title')}
      description={t('sessions.leave.body')}
      confirmLabel={t('sessions.leave.confirm')}
      cancelLabel={t('sessions.leave.cancel')}
      destructive
      onConfirm={confirmLeaving}
    />
  );
}
