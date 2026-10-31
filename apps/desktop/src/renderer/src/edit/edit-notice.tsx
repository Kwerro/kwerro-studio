// SPDX-License-Identifier: GPL-3.0-or-later

import { t, type MessageKey } from '../i18n';
import { tabEditNotice, type Editability } from './editability';

/** Short labels for reasons that switch off every edit action of a tab. */
const LABELS: Partial<Record<MessageKey, MessageKey>> = {
  'edit.off.readOnly': 'edit.notice.readOnly',
  'edit.off.view': 'edit.notice.view',
};

/** Says, in the tab's toolbar, why nothing can be changed here. */
export function EditNotice({ editable }: { editable: Editability }) {
  const reason = tabEditNotice(editable);
  const label = reason && LABELS[reason];
  if (!reason || !label) return null;
  return (
    <span
      role="note"
      data-edit-notice={reason}
      title={t(reason)}
      className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted uppercase"
    >
      {t(label)}
      <span className="sr-only">: {t(reason)}</span>
    </span>
  );
}
