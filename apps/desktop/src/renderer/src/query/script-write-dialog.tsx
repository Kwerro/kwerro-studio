// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { inlineLiteralText, parseCanonical } from '@burrowly/core';
import type {
  ScriptWritePreviewResponse,
  ScriptWriteRunResponse,
  ScriptWriteFact,
} from '@burrowly/shared';
import { Button, Dialog, Field, Input } from '@burrowly/ui';
import type { CollectionTab } from '../browse/store';
import { errorMessage } from '../error-message';
import { formatCount } from '../format';
import { t, type MessageKey } from '../i18n';
import type { ScriptWrite } from './query-state';

/**
 * Runs a Script-mode write (`insertMany(…)`, `drop()`, …). Nothing runs
 * before main says what it would do (the preview changes nothing) and the
 * user confirms: by typing a name for writes that drop or reach every
 * document, else with a click. A running write can be stopped. Once it
 * has run, the dialog closes and its summary opens as a result tab.
 */
export function ScriptWriteDialog({
  tab,
  write,
  onDone,
  onClose,
}: {
  tab: CollectionTab;
  write: ScriptWrite;
  /** The write ran: what it did. */
  onDone: (written: ScriptWriteRunResponse) => void;
  /** Closed without running, or after an error; `changed` says whether anything may have been written. */
  onClose: (changed: boolean) => void;
}) {
  const [confirmation, setConfirmation] = useState('');
  const requestId = useRef<string | null>(null);
  const [stopping, setStopping] = useState(false);

  const preview = useMutation({
    mutationFn: () =>
      window.burrowly.edit.scriptPreview({
        connectionId: tab.connectionId,
        database: tab.database,
        collection: tab.collection,
        statement: write.script,
      }),
  });
  const run = useMutation({
    mutationFn: (shown: ScriptWritePreviewResponse) => {
      const id = crypto.randomUUID();
      requestId.current = id;
      return window.burrowly.edit.scriptRun({
        previewId: shown.previewId,
        requestId: id,
        ...(shown.confirm.by === 'name' && { confirmation }),
      });
    },
    onSuccess: onDone,
  });
  const { mutate: requestPreview } = preview;
  useEffect(() => requestPreview(), [requestPreview]);

  const shown = preview.data;
  const step = run.isPending ? 'running' : run.isError ? 'failed' : shown ? 'confirm' : 'preview';
  const byName = shown?.confirm.by === 'name' ? shown.confirm : undefined;
  const confirmed = !byName || confirmation === byName.name;
  const requestRun = () => {
    if (shown && confirmed && !run.isPending) run.mutate(shown);
  };
  const stop = () => {
    const id = requestId.current;
    if (!id) return;
    setStopping(true);
    void window.burrowly.edit.cancel({ requestId: id }).catch(() => undefined);
  };
  const close = () => {
    if (step !== 'running') onClose(run.isError);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      size="lg"
      title={t('script.write.title')}
      footer={
        <div className="ml-auto flex gap-2">
          {(step === 'preview' || step === 'confirm') && (
            <Button variant="secondary" onClick={close}>
              {t('edit.document.cancel')}
            </Button>
          )}
          {step === 'confirm' && shown && (
            <Button
              variant={byName ? 'danger' : 'primary'}
              onClick={requestRun}
              disabled={!confirmed}
            >
              {t('script.write.run', { operation: shown.operation })}
            </Button>
          )}
          {step === 'running' && (
            <Button variant="secondary" onClick={stop} disabled={stopping}>
              {stopping ? t('edit.bulk.stopping') : t('edit.bulk.stop')}
            </Button>
          )}
          {step === 'failed' && <Button onClick={close}>{t('edit.bulk.close')}</Button>}
        </div>
      }
    >
      <div className="flex flex-col gap-3 text-sm" data-testid="script-write">
        <code
          className="truncate rounded bg-sidebar px-2 py-1 font-mono text-xs"
          title={write.script}
        >
          {write.script}
        </code>
        {preview.isPending && (
          <p role="status" className="text-muted">
            {t('script.write.previewing')}
          </p>
        )}
        {preview.isError && (
          <p role="alert" className="text-danger">
            {errorMessage(preview.error)}
          </p>
        )}
        {shown && <PreviewSummary preview={shown} />}
        {byName && step === 'confirm' && (
          <Field
            label={t('script.write.confirmName', {
              of: t(`script.write.of.${byName.of}`),
              name: byName.name,
            })}
          >
            {(control) => (
              <Input
                {...control}
                value={confirmation}
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                onChange={(event) => setConfirmation(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') requestRun();
                }}
              />
            )}
          </Field>
        )}
        {step === 'running' && (
          <p role="status" className="text-muted">
            {t('edit.bulk.running')}
          </p>
        )}
        {run.isError && (
          <p role="alert" className="text-danger">
            {errorMessage(run.error)}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/** How a fact reads: its key when it counts one thing, and when it counts several. */
const FACTS: Record<ScriptWriteFact, { one: MessageKey; many: MessageKey; unknown?: MessageKey }> =
  {
    inserts: { one: 'script.write.fact.insertsOne', many: 'script.write.fact.inserts' },
    matches: {
      one: 'script.write.fact.matchesOne',
      many: 'script.write.fact.matches',
      unknown: 'script.write.fact.matchesUnknown',
    },
    matchesFirst: { one: 'script.write.fact.matchesFirst', many: 'script.write.fact.matchesNone' },
    total: { one: 'script.write.fact.totalOne', many: 'script.write.fact.total' },
    mayInsert: { one: 'script.write.fact.mayInsert', many: 'script.write.fact.mayInsert' },
    operations: { one: 'script.write.fact.operationsOne', many: 'script.write.fact.operations' },
    createsCollection: {
      one: 'script.write.fact.createsCollection',
      many: 'script.write.fact.createsCollection',
    },
    createsView: { one: 'script.write.fact.createsView', many: 'script.write.fact.createsView' },
    viewOn: { one: 'script.write.fact.viewOn', many: 'script.write.fact.viewOn' },
    collectionExists: {
      one: 'script.write.fact.collectionExists',
      many: 'script.write.fact.collectionExists',
    },
    renamesTo: { one: 'script.write.fact.renamesTo', many: 'script.write.fact.renamesTo' },
    dropsTarget: { one: 'script.write.fact.dropsTarget', many: 'script.write.fact.dropsTarget' },
    validates: { one: 'script.write.fact.validates', many: 'script.write.fact.validates' },
    dropsCollection: {
      one: 'script.write.fact.dropsCollection',
      many: 'script.write.fact.dropsCollection',
    },
    dropsDatabase: {
      one: 'script.write.fact.dropsDatabase',
      many: 'script.write.fact.dropsDatabase',
    },
    collections: { one: 'script.write.fact.collections', many: 'script.write.fact.collections' },
    profilingFrom: {
      one: 'script.write.fact.profilingFrom',
      many: 'script.write.fact.profilingFrom',
    },
    profilingTo: { one: 'script.write.fact.profilingTo', many: 'script.write.fact.profilingTo' },
    killsOp: { one: 'script.write.fact.killsOp', many: 'script.write.fact.killsOp' },
    createsIndex: { one: 'script.write.fact.createsIndex', many: 'script.write.fact.createsIndex' },
    indexExists: { one: 'script.write.fact.indexExists', many: 'script.write.fact.indexExists' },
    dropsIndex: { one: 'script.write.fact.dropsIndex', many: 'script.write.fact.dropsIndex' },
    hidesIndex: { one: 'script.write.fact.hidesIndex', many: 'script.write.fact.hidesIndex' },
    unhidesIndex: { one: 'script.write.fact.unhidesIndex', many: 'script.write.fact.unhidesIndex' },
    createsSearchIndex: {
      one: 'script.write.fact.createsSearchIndex',
      many: 'script.write.fact.createsSearchIndex',
    },
    updatesSearchIndex: {
      one: 'script.write.fact.updatesSearchIndex',
      many: 'script.write.fact.updatesSearchIndex',
    },
    dropsSearchIndex: {
      one: 'script.write.fact.dropsSearchIndex',
      many: 'script.write.fact.dropsSearchIndex',
    },
  };

export function PreviewSummary({
  preview,
}: {
  preview: Omit<ScriptWritePreviewResponse, 'previewId'>;
}) {
  const { target, facts, samples, notes } = preview;
  const where = target.collection ?? target.database;
  return (
    <div className="flex flex-col gap-2" data-testid="script-write-preview">
      <p>{t('script.write.target', { target: where })}</p>
      <ul className="flex flex-col gap-1" role="status">
        {facts.map(({ fact, count, name }, i) => {
          const keys = FACTS[fact];
          // The collection's size is only worth saying when known.
          if (fact === 'total' && (count === null || count === undefined)) return null;
          const key =
            count === null ? (keys.unknown ?? keys.many) : count === 1 ? keys.one : keys.many;
          return (
            <li key={i}>
              {t(key, {
                count: count === null || count === undefined ? '' : formatCount(count),
                name: name ?? '',
                target: where,
              })}
            </li>
          );
        })}
      </ul>
      {samples.length > 0 && (
        <>
          <span className="text-xs text-muted">{t('script.write.samples')}</span>
          <ul className="flex flex-col gap-1 rounded border border-border bg-sidebar p-2 font-mono text-xs">
            {samples.map((sample, i) => (
              <li key={i} className="truncate">
                {inlineLiteralText(parseCanonical(sample))}
              </li>
            ))}
          </ul>
        </>
      )}
      {notes.map((note) => (
        <p
          key={note}
          className={
            note === 'noUndo' || note === 'everyDocument' || note === 'locks'
              ? 'text-xs text-warning'
              : 'text-xs text-muted'
          }
        >
          {t(`script.write.note.${note}`)}
        </p>
      ))}
    </div>
  );
}
