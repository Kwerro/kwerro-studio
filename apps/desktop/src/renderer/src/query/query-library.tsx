// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, type FormEvent, type ReactNode } from 'react';
import { queryScriptText } from '@burrowly/core';
import type { CollectionRef, QueryText } from '@burrowly/shared';
import { SAVED_NAME_MAX_LENGTH } from '@burrowly/shared';
import { Button, Dialog, Field, Input, Popover } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { t } from '../i18n';
import {
  useDeleteHistory,
  useDeleteSavedQuery,
  useHistory,
  useSavedQueries,
  useSaveQuery,
} from './library-queries';

export interface QueryLibraryProps {
  /** The tab's collection: its history and saved queries are listed. */
  target: CollectionRef;
  /** What Save would keep now; null when there is nothing to save. */
  toSave: () => QueryText | null;
  /** Puts a query in the editor, without running it. */
  onOpen: (query: QueryText) => void;
  /** Shows why Save did nothing; null clears it. */
  onNotice: (notice: string | null) => void;
}

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** A query as one line of script, the way both editor modes can read it. */
function queryText(query: QueryText, collection: string): string {
  return query.mode === 'script' ? query.script : queryScriptText(query.query, collection);
}

function QueryLine({ query, collection }: { query: QueryText; collection: string }) {
  const text = queryText(query, collection);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="shrink-0 rounded border border-border px-1 text-[10px] text-muted uppercase">
        {t(`query.mode.${query.mode}`)}
      </span>
      <span className="truncate font-mono text-xs" title={text}>
        {text.replace(/\s+/g, ' ').trim()}
      </span>
    </span>
  );
}

function ListState({ children }: { children: ReactNode }) {
  return <p className="px-3 py-4 text-sm text-muted">{children}</p>;
}

/**
 * History, Saved and Save for the query bar. History lists the queries run
 * on the collection, newest first; Saved lists the queries saved for it by
 * name. Picking one puts it in the editor without running it.
 */
export function QueryLibrary({ target, toSave, onOpen, onNotice }: QueryLibraryProps) {
  const [open, setOpen] = useState<'history' | 'saved' | null>(null);
  const [saving, setSaving] = useState<QueryText | null>(null);
  const pick = (query: QueryText) => {
    setOpen(null);
    onOpen(query);
  };
  const startSave = () => {
    const query = toSave();
    onNotice(query ? null : t('library.nothingToSave'));
    setSaving(query);
  };
  const toggle = (which: 'history' | 'saved') => (next: boolean) => setOpen(next ? which : null);

  return (
    <div className="ml-auto flex items-center gap-1">
      <Popover
        open={open === 'history'}
        onOpenChange={toggle('history')}
        label={t('library.history')}
        trigger={
          <Button size="sm" variant="ghost">
            {t('library.history')}
          </Button>
        }
      >
        <HistoryList target={target} onPick={pick} />
      </Popover>
      <Popover
        open={open === 'saved'}
        onOpenChange={toggle('saved')}
        label={t('library.saved')}
        trigger={
          <Button size="sm" variant="ghost">
            {t('library.saved')}
          </Button>
        }
      >
        <SavedList target={target} onPick={pick} />
      </Popover>
      <Button size="sm" variant="ghost" onClick={startSave}>
        {t('library.save')}
      </Button>
      {saving && <SaveDialog target={target} query={saving} onClose={() => setSaving(null)} />}
    </div>
  );
}

function HistoryList({
  target,
  onPick,
}: {
  target: CollectionRef;
  onPick: (query: QueryText) => void;
}) {
  const history = useHistory(target, true);
  const remove = useDeleteHistory(target);
  const [confirmClear, setConfirmClear] = useState(false);
  const entries = history.data?.entries ?? [];

  return (
    <>
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <h2 className="text-xs font-semibold">
          {t('library.historyOf', { collection: target.collection })}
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
        <ListState>{t('library.loading')}</ListState>
      ) : history.isError ? (
        <ListState>{errorMessage(history.error)}</ListState>
      ) : entries.length === 0 ? (
        <ListState>{t('library.historyEmpty')}</ListState>
      ) : (
        <ul className="min-h-0 overflow-y-auto py-1" aria-label={t('library.history')}>
          {entries.map((entry) => (
            <li key={entry.id} className="group flex items-center gap-1 px-1">
              <button
                type="button"
                className="flex min-w-0 flex-1 flex-col gap-0.5 rounded px-2 py-1 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
                onClick={() => onPick(entry.query)}
              >
                <QueryLine query={entry.query} collection={target.collection} />
                <span className="text-[11px] text-muted">
                  {timeFormat.format(new Date(entry.ranAt))}
                </span>
              </button>
              <DeleteButton
                label={t('library.deleteHistory')}
                onClick={() => remove.mutate(entry.id)}
              />
            </li>
          ))}
        </ul>
      )}
      {remove.isError && (
        <p className="px-3 pb-2 text-xs text-danger">{errorMessage(remove.error)}</p>
      )}
    </>
  );
}

function SavedList({
  target,
  onPick,
}: {
  target: CollectionRef;
  onPick: (query: QueryText) => void;
}) {
  const saved = useSavedQueries(target, true);
  const remove = useDeleteSavedQuery(target);
  const queries = saved.data?.queries ?? [];

  return (
    <>
      <div className="border-b border-border px-3 py-2">
        <h2 className="text-xs font-semibold">
          {t('library.savedFor', { collection: target.collection })}
        </h2>
      </div>
      {saved.isPending ? (
        <ListState>{t('library.loading')}</ListState>
      ) : saved.isError ? (
        <ListState>{errorMessage(saved.error)}</ListState>
      ) : queries.length === 0 ? (
        <ListState>{t('library.savedEmpty')}</ListState>
      ) : (
        <ul className="min-h-0 overflow-y-auto py-1" aria-label={t('library.saved')}>
          {queries.map((query) => (
            <li key={query.id} className="flex items-center gap-1 px-1">
              <button
                type="button"
                className="flex min-w-0 flex-1 flex-col gap-0.5 rounded px-2 py-1 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
                onClick={() => onPick(query.query)}
              >
                <span className="truncate text-sm font-medium">{query.name}</span>
                <QueryLine query={query.query} collection={target.collection} />
              </button>
              <DeleteButton
                label={t('library.deleteSaved', { name: query.name })}
                onClick={() => remove.mutate(query.id)}
              />
            </li>
          ))}
        </ul>
      )}
      {remove.isError && (
        <p className="px-3 pb-2 text-xs text-danger">{errorMessage(remove.error)}</p>
      )}
    </>
  );
}

function DeleteButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="shrink-0 rounded px-1.5 py-0.5 text-muted hover:bg-hover hover:text-danger focus-visible:outline-2 focus-visible:outline-focus"
    >
      <span aria-hidden>×</span>
    </button>
  );
}

function SaveDialog({
  target,
  query,
  onClose,
}: {
  target: CollectionRef;
  query: QueryText;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const saved = useSavedQueries(target, true);
  const save = useSaveQuery(target);
  const trimmed = name.trim();
  const replaces = saved.data?.queries.some((other) => other.name === trimmed) ?? false;
  const formId = 'save-query-form';

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!trimmed) return;
    save.mutate({ name: trimmed, query }, { onSuccess: onClose });
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={t('library.saveTitle')}
      description={t('library.saveDescription', { collection: target.collection })}
      footer={
        <>
          <Button type="submit" form={formId} disabled={!trimmed || save.isPending}>
            {replaces ? t('library.replace') : t('library.save')}
          </Button>
          <Button variant="secondary" onClick={onClose}>
            {t('library.cancel')}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="flex flex-col gap-3">
        <Field
          label={t('library.name')}
          {...(replaces && { hint: t('library.replaces') })}
          {...(save.isError && { error: errorMessage(save.error) })}
        >
          {(props) => (
            <Input
              {...props}
              autoFocus
              maxLength={SAVED_NAME_MAX_LENGTH}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <pre className="max-h-40 overflow-auto rounded-md border border-border bg-bg p-2 font-mono text-xs whitespace-pre-wrap">
          {queryText(query, target.collection)}
        </pre>
      </form>
    </Dialog>
  );
}
