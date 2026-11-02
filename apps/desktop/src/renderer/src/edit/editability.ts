// SPDX-License-Identifier: GPL-3.0-or-later

import type { EditTargetResponse } from '@burrowly/shared';
import type { MessageKey } from '../i18n';

/** The ways a tab can change data. */
export const editActions = [
  'insert',
  'editInline',
  'editDocument',
  'delete',
  'bulkUpdate',
  'bulkDelete',
] as const;
export type EditAction = (typeof editActions)[number];

export interface EditContext {
  /** The connection's saved profile says read-only. */
  readOnly: boolean;
  /** What the server allows on the shown result's collection; undefined until known. */
  target: EditTargetResponse | undefined;
  /** The shown result has a projection, so documents on screen may be partial or reshaped. */
  projected: boolean;
  /** The shown result has a skip or limit, which bulk operations cannot honour. */
  bounded: boolean;
  /**
   * The shown result is a find with cursor options (a collation, a hint, …),
   * so its filter alone may select other documents than those shown.
   */
  scripted?: boolean;
}

/** For each action, null when it is allowed, else why it is not. */
export type Editability = Record<EditAction, MessageKey | null>;

function all(reason: MessageKey | null): Editability {
  return Object.fromEntries(editActions.map((action) => [action, reason])) as Editability;
}

/**
 * Which edit actions a tab offers. Main checks read-only again before every
 * write, and the server has the last word; this only keeps actions the
 * server would refuse out of the way, with the reason shown instead.
 */
export function editability({
  readOnly,
  target,
  projected,
  bounded,
  scripted = false,
}: EditContext): Editability {
  if (readOnly) return all('edit.off.readOnly');
  if (!target) return all('edit.off.unknown');
  if (target.type === 'view') return all('edit.off.view');
  const result = all(null);
  if (!target.documentEdits) {
    result.editInline = 'edit.off.oldServer';
    result.editDocument = 'edit.off.oldServer';
  }
  // A projection may cut arrays or compute fields: edit the full document instead.
  if (projected && result.editInline === null) result.editInline = 'edit.off.projected';
  if (bounded) {
    result.bulkUpdate = 'edit.off.bounded';
    result.bulkDelete = 'edit.off.bounded';
  } else if (scripted) {
    result.bulkUpdate = 'edit.off.scripted';
    result.bulkDelete = 'edit.off.scripted';
  }
  return result;
}

/** The reason shown for the whole tab, when no action that changes documents is possible. */
export function tabEditNotice(editable: Editability): MessageKey | null {
  const reasons = new Set(Object.values(editable));
  if (reasons.size !== 1) return null;
  const [reason] = reasons;
  return reason ?? null;
}
