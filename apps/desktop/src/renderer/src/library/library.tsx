// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, type FormEvent, type ReactNode } from 'react';
import type { CollectionRef, HistoryDeleteRequest } from '@burrowly/shared';
import { SAVED_NAME_MAX_LENGTH } from '@burrowly/shared';
import { Button, Dialog, Field, Input, Popover } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { t, type MessageKey } from '../i18n';
import { useDeleteHistory, useDeleteSaved, useHistory, useSave, useSaved } from './library-queries';

/** What a library keeps (queries, pipelines), and how it shows and stores them. */
export interface LibraryKind<T> {
  /** Names its cached lists. */
  cacheKey: string;
  historyList(ref: CollectionRef): Promise<{ id: string; ranAt: string; text: T }[]>;
  historyDelete(request: HistoryDeleteRequest): Promise<unknown>;
  savedList(ref: CollectionRef): Promise<{ id: string; name: string; text: T }[]>;
  savedSave(request: CollectionRef & { name: string }, text: T): Promise<unknown>;
  savedDelete(id: string): Promise<unknown>;
  /** One line showing a text in a list. */
  Line: (props: { text: T; collection: string }) => ReactNode;
  /** The whole text, shown when saving it. */
  fullText(text: T, collection: string): string;
  strings: {
    historyOf: MessageKey;
    historyEmpty: MessageKey;
    savedFor: MessageKey;
    savedEmpty: MessageKey;
    deleteSaved: MessageKey;
    saveTitle: MessageKey;
    replaces: MessageKey;
    nothingToSave: MessageKey;
  };
}

export interface LibraryProps<T> {
  kind: LibraryKind<T>;
  /** The tab's collection: its history and saved texts are listed. */
  target: CollectionRef;
  /** What Save would keep now; null when there is nothing to save. */
  toSave: () => T | null;
  /** Puts a text in the editor, without running it. */
  onOpen: (text: T) => void;
  /** Shows why Save did nothing; null clears it. */
  onNotice: (notice: string | null) => void;
}

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function ListState({ children }: { children: ReactNode }) {
  return <p className="px-3 py-4 text-sm text-muted">{children}</p>;
}

/**
 * History, Saved and Save, for the query bar and the pipeline editor.
 * History lists what ran on the collection, newest first; Saved lists what
 * was saved for it by name. Picking one puts it in the editor without
 * running it.
 */
export function Library<T>({ kind, target, toSave, onOpen, onNotice }: LibraryProps<T>) {
  const [open, setOpen] = useState<'history' | 'saved' | null>(null);
  const [saving, setSaving] = useState<{ text: T } | null>(null);
  const pick = (text: T) => {
    setOpen(null);
    onOpen(text);
  };
  const startSave = () => {
    const text = toSave();
    onNotice(text === null ? t(kind.strings.nothingToSave) : null);
    setSaving(text === null ? null : { text });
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
        <HistoryList kind={kind} target={target} onPick={pick} />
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
        <SavedList kind={kind} target={target} onPick={pick} />
      </Popover>
      <Button size="sm" variant="ghost" onClick={startSave}>
        {t('library.save')}
      </Button>
      {saving && (
        <SaveDialog
          kind={kind}
          target={target}
          text={saving.text}
          onClose={() => setSaving(null)}
        />
      )}
    </div>
  );
}

export interface HistoryButtonProps<T> {
  kind: LibraryKind<T>;
  target: CollectionRef;
  onOpen: (text: T) => void;
}

/** A clock icon that opens the same history as the History button, for beside an editor. */
export function HistoryButton<T>({ kind, target, onOpen }: HistoryButtonProps<T>) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={t('library.history')}
      trigger={
        <button
          type="button"
          aria-label={t('library.recent')}
          title={t('library.history')}
          className="rounded p-0.5 text-muted hover:bg-hover hover:text-text focus-visible:outline-2 focus-visible:outline-focus"
        >
          <ClockIcon />
        </button>
      }
    >
      <HistoryList
        kind={kind}
        target={target}
        onPick={(text) => {
          setOpen(false);
          onOpen(text);
        }}
      />
    </Popover>
  );
}

function ClockIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 16 16"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    >
      <path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9" />
      <path d="M2 2.5v2.4h2.4" />
      <path d="M8 5v3.2l2 1.3" />
    </svg>
  );
}

function HistoryList<T>({
  kind,
  target,
  onPick,
}: {
  kind: LibraryKind<T>;
  target: CollectionRef;
  onPick: (text: T) => void;
}) {
  const history = useHistory(kind, target, true);
  const remove = useDeleteHistory(kind, target);
  const [confirmClear, setConfirmClear] = useState(false);
  const entries = history.data ?? [];
  const { Line } = kind;

  return (
    <>
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <h2 className="text-xs font-semibold">
          {t(kind.strings.historyOf, { collection: target.collection })}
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
        <ListState>{t(kind.strings.historyEmpty)}</ListState>
      ) : (
        <ul className="min-h-0 overflow-y-auto py-1" aria-label={t('library.history')}>
          {entries.map((entry) => (
            <li key={entry.id} className="group flex items-center gap-1 px-1">
              <button
                type="button"
                className="flex min-w-0 flex-1 flex-col gap-0.5 rounded px-2 py-1 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
                onClick={() => onPick(entry.text)}
              >
                <Line text={entry.text} collection={target.collection} />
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

function SavedList<T>({
  kind,
  target,
  onPick,
}: {
  kind: LibraryKind<T>;
  target: CollectionRef;
  onPick: (text: T) => void;
}) {
  const saved = useSaved(kind, target, true);
  const remove = useDeleteSaved(kind, target);
  const items = saved.data ?? [];
  const { Line } = kind;

  return (
    <>
      <div className="border-b border-border px-3 py-2">
        <h2 className="text-xs font-semibold">
          {t(kind.strings.savedFor, { collection: target.collection })}
        </h2>
      </div>
      {saved.isPending ? (
        <ListState>{t('library.loading')}</ListState>
      ) : saved.isError ? (
        <ListState>{errorMessage(saved.error)}</ListState>
      ) : items.length === 0 ? (
        <ListState>{t(kind.strings.savedEmpty)}</ListState>
      ) : (
        <ul className="min-h-0 overflow-y-auto py-1" aria-label={t('library.saved')}>
          {items.map((item) => (
            <li key={item.id} className="flex items-center gap-1 px-1">
              <button
                type="button"
                className="flex min-w-0 flex-1 flex-col gap-0.5 rounded px-2 py-1 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
                onClick={() => onPick(item.text)}
              >
                <span className="truncate text-sm font-medium">{item.name}</span>
                <Line text={item.text} collection={target.collection} />
              </button>
              <DeleteButton
                label={t(kind.strings.deleteSaved, { name: item.name })}
                onClick={() => remove.mutate(item.id)}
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

function SaveDialog<T>({
  kind,
  target,
  text,
  onClose,
}: {
  kind: LibraryKind<T>;
  target: CollectionRef;
  text: T;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const saved = useSaved(kind, target, true);
  const save = useSave(kind, target);
  const trimmed = name.trim();
  const replaces = saved.data?.some((other) => other.name === trimmed) ?? false;
  const formId = `save-${kind.cacheKey}-form`;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!trimmed) return;
    save.mutate({ name: trimmed, text }, { onSuccess: onClose });
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={t(kind.strings.saveTitle)}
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
          {...(replaces && { hint: t(kind.strings.replaces) })}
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
          {kind.fullText(text, target.collection)}
        </pre>
      </form>
    </Dialog>
  );
}
