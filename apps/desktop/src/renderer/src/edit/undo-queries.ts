// SPDX-License-Identifier: GPL-3.0-or-later

import type { UndoKind, UndoOutcome } from '@burrowly/shared';
import type { MessageKey } from '../i18n';

/** The session's undoable changes of a connection; refreshed after every write. */
export const undoListKey = (connectionId: string) => ['undo-list', connectionId] as const;

export const UNDO_OUTCOMES: Record<UndoOutcome, MessageKey> = {
  undone: 'edit.undone',
  changed: 'edit.undo.changed',
  gone: 'edit.undo.gone',
  exists: 'edit.undo.exists',
  expired: 'edit.undo.expired',
};

export const UNDO_KINDS: Record<UndoKind, MessageKey> = {
  update: 'edit.changes.kind.update',
  idChange: 'edit.changes.kind.idChange',
  insert: 'edit.changes.kind.insert',
  delete: 'edit.changes.kind.delete',
};
