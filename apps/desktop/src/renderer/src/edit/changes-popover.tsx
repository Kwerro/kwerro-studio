// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Popover } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { t } from '../i18n';
import { UNDO_KINDS, undoListKey } from './undo-queries';

/**
 * This session's single-document changes on the connection, newest first,
 * each with Undo. Bulk changes are not listed: they cannot be undone.
 */
export function ChangesPopover({
  connectionId,
  onUndo,
}: {
  connectionId: string;
  onUndo: (undoId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const list = useQuery({
    queryKey: undoListKey(connectionId),
    queryFn: () => window.burrowly.edit.undoList({ connectionId }),
    enabled: open,
    staleTime: 0,
  });
  const entries = list.data?.entries ?? [];
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={t('edit.changes.label')}
      trigger={
        <Button size="sm" variant="secondary">
          {t('edit.changes.open')}
        </Button>
      }
    >
      <div className="flex min-h-0 flex-col gap-2 p-3">
        <h3 className="font-semibold">{t('edit.changes.label')}</h3>
        {list.isError && (
          <p role="alert" className="text-danger">
            {errorMessage(list.error)}
          </p>
        )}
        {list.isSuccess && entries.length === 0 && (
          <p className="text-muted">{t('edit.changes.empty')}</p>
        )}
        {entries.length > 0 && (
          <ul className="flex min-h-0 flex-col divide-y divide-border overflow-y-auto">
            {entries.map((entry) => (
              <li key={entry.undoId} className="flex items-center gap-2 py-1.5">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span>
                    {t(UNDO_KINDS[entry.kind])}{' '}
                    <span className="font-mono text-xs">
                      {entry.collection} {entry.id}
                    </span>
                  </span>
                  <time dateTime={entry.at} className="text-xs text-muted">
                    {new Date(entry.at).toLocaleTimeString()}
                  </time>
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={t('edit.changes.undoOne', {
                    change: `${t(UNDO_KINDS[entry.kind])} ${entry.collection} ${entry.id}`,
                  })}
                  onClick={() => onUndo(entry.undoId)}
                >
                  {t('edit.undo')}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted">{t('edit.changes.note')}</p>
      </div>
    </Popover>
  );
}
