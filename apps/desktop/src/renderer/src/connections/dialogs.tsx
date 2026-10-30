// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect } from 'react';
import { ConfirmDialog } from '@burrowly/ui';
import { useBrowseUi } from '../browse/store';
import { t } from '../i18n';
import { ConnectionEditor } from './editor/connection-editor';
import { duplicateState, editorStateFrom, newEditorState } from './editor-model';
import { folderPaths } from './folders';
import { useConnectionList, useDeleteConnection } from './queries';
import { useConnectionsUi } from './store';

/** Opens the editor for whatever the store says is being added or edited. */
export function ConnectionEditorHost() {
  const target = useConnectionsUi((ui) => ui.editor);
  const closeEditor = useConnectionsUi((ui) => ui.closeEditor);
  const { data } = useConnectionList();

  const stored =
    target && target.kind !== 'new'
      ? data?.connections.find((c) => c.profile.id === target.id)
      : undefined;
  const missing = target !== null && target.kind !== 'new' && data !== undefined && !stored;

  // The connection was deleted (e.g. in another window) while the editor was opening.
  useEffect(() => {
    if (missing) closeEditor();
  }, [missing, closeEditor]);

  if (!target || !data || missing) return null;
  let initial;
  if (target.kind === 'new') initial = newEditorState();
  else if (!stored) return null;
  else if (target.kind === 'edit') initial = editorStateFrom(stored);
  else initial = duplicateState(stored, t('duplicate.name', { name: stored.profile.name }));

  return (
    <ConnectionEditor
      // A new target starts a fresh editor; list refreshes keep the one being edited.
      key={target.kind === 'new' ? 'new' : `${target.kind}:${target.id}`}
      initial={initial}
      isNew={target.kind !== 'edit'}
      folders={folderPaths(data.connections)}
      secretStorage={data.secretStorage}
      onClose={closeEditor}
    />
  );
}

export function DeleteConnectionDialog() {
  const deletingId = useConnectionsUi((ui) => ui.deletingId);
  const askDelete = useConnectionsUi((ui) => ui.askDelete);
  const select = useConnectionsUi((ui) => ui.select);
  const { data } = useConnectionList();
  const remove = useDeleteConnection();
  const stored = data?.connections.find((c) => c.profile.id === deletingId);

  return (
    <ConfirmDialog
      open={stored !== undefined}
      onOpenChange={(open) => !open && askDelete(null)}
      title={t('delete.title', { name: stored?.profile.name ?? '' })}
      description={t('delete.body')}
      confirmLabel={t('delete.confirm')}
      cancelLabel={t('delete.cancel')}
      destructive
      onConfirm={() => {
        if (!stored) return;
        const { id } = stored.profile;
        void remove.mutateAsync(id).then(() => {
          useBrowseUi.getState().closeConnectionTabs(id);
          if (useConnectionsUi.getState().selectedId === id) select(null);
        });
      }}
    />
  );
}
