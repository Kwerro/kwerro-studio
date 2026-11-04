// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ShellRef } from '@burrowly/shared';
import { Button, Popover } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { t } from '../i18n';

const historyKey = (ref: ShellRef) => ['shell-history', ref.connectionId, ref.database] as const;

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * The inputs kept for the shell's connection and database, newest first.
 * Picking one puts it in the input without running it. Read each time it
 * opens.
 */
export function ShellHistoryPicker({
  shellRef,
  onPick,
  onDeleted,
}: {
  shellRef: ShellRef;
  onPick: (code: string) => void;
  /** An entry was deleted (by its code), or all of them (undefined). */
  onDeleted: (code?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const client = useQueryClient();
  const history = useQuery({
    queryKey: historyKey(shellRef),
    queryFn: () => window.burrowly.shell.historyList(shellRef),
    enabled: open,
    staleTime: 0,
    gcTime: 0,
  });
  const remove = useMutation({
    mutationFn: (entry?: { id: string; code: string }) =>
      window.burrowly.shell.historyDelete({ ...shellRef, ...(entry && { id: entry.id }) }),
    onSuccess: (_result, entry) => onDeleted(entry?.code),
    onSettled: () => client.invalidateQueries({ queryKey: historyKey(shellRef) }),
  });
  const entries = history.data?.entries ?? [];

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setConfirmClear(false);
      }}
      label={t('shell.history')}
      trigger={
        <Button size="sm" variant="ghost">
          {t('shell.history')}
        </Button>
      }
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <h2 className="text-xs font-semibold">
          {t('shell.historyOf', { database: shellRef.database })}
        </h2>
        {entries.length > 0 && (
          <Button
            size="sm"
            variant={confirmClear ? 'danger' : 'ghost'}
            onClick={() => {
              if (!confirmClear) {
                setConfirmClear(true);
                return;
              }
              setConfirmClear(false);
              remove.mutate(undefined);
            }}
          >
            {confirmClear ? t('library.clearConfirm') : t('library.clear')}
          </Button>
        )}
      </div>
      {history.isPending ? (
        <p className="px-3 py-4 text-sm text-muted">{t('library.loading')}</p>
      ) : history.isError ? (
        <p className="px-3 py-4 text-sm text-muted">{errorMessage(history.error)}</p>
      ) : entries.length === 0 ? (
        <p className="px-3 py-4 text-sm text-muted">{t('shell.historyEmpty')}</p>
      ) : (
        <ul className="min-h-0 overflow-y-auto py-1" aria-label={t('shell.history')}>
          {entries.map((entry) => (
            <li key={entry.id} className="flex items-center gap-1 px-1">
              <button
                type="button"
                className="flex min-w-0 flex-1 flex-col gap-0.5 rounded px-2 py-1 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
                onClick={() => {
                  setOpen(false);
                  onPick(entry.code);
                }}
              >
                <span className="truncate font-mono text-xs" title={entry.code}>
                  {entry.code.replace(/\s+/g, ' ')}
                </span>
                <span className="text-[11px] text-muted">
                  {timeFormat.format(new Date(entry.ranAt))}
                </span>
              </button>
              <button
                type="button"
                aria-label={t('library.deleteHistory')}
                className="rounded px-1.5 text-muted hover:bg-hover hover:text-text focus-visible:outline-2 focus-visible:outline-focus"
                onClick={() => remove.mutate({ id: entry.id, code: entry.code })}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {remove.isError && (
        <p className="px-3 pb-2 text-xs text-danger">{errorMessage(remove.error)}</p>
      )}
    </Popover>
  );
}
