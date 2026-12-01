// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { inlineLiteralText, parseCanonical, parseQueryDocument } from '@kwerro/core';
import type { BulkKind, BulkPreviewResponse, BulkRunResponse } from '@kwerro/shared';
import { Button, Dialog, Field, Input } from '@kwerro/ui';
import { errorMessage } from '../error-message';
import { formatCount } from '../format';
import { t } from '../i18n';
import { QueryEditor } from '../query/query-editor';
import { syntaxErrorText } from '../query/query-state';
import type { DocumentTarget } from './document-loading';

const UPDATE_PLACEHOLDER = '{ $set: { field: value } }';

/**
 * Updates or deletes every document the shown result's filter matches.
 * Nothing runs before a preview from the server (how many match, a few of
 * them) and an explicit confirmation; a change to every document needs the
 * collection's name typed. A running change can be stopped.
 */
export function BulkDialog({
  target,
  kind,
  filter,
  selected = false,
  onClose,
}: {
  /** The filter names documents the user selected, by _id: the title says so. */
  selected?: boolean;
  target: DocumentTarget;
  kind: BulkKind;
  /** The filter of the shown result, as typed; empty for every document. */
  filter: string;
  /** Called when the dialog closes; `changed` says whether anything may have changed. */
  onClose: (changed: boolean) => void;
}) {
  const [update, setUpdate] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const requestId = useRef<string | null>(null);

  const preview = useMutation({
    mutationFn: (text: string) =>
      window.kwerro.edit.bulkPreview({
        ...target,
        kind,
        filter,
        ...(kind === 'update' && { update: text }),
      }),
  });
  const run = useMutation({
    mutationFn: (shown: BulkPreviewResponse) => {
      const id = crypto.randomUUID();
      requestId.current = id;
      return window.kwerro.edit.bulkRun({
        previewId: shown.previewId,
        requestId: id,
        ...(shown.wholeCollection && { confirmation }),
      });
    },
  });
  const [stopping, setStopping] = useState(false);
  const stop = () => {
    const id = requestId.current;
    if (!id) return;
    setStopping(true);
    void window.kwerro.edit.cancel({ requestId: id }).catch(() => undefined);
  };

  // A delete has nothing to compose: it is previewed straight away.
  const { mutate: requestPreview } = preview;
  useEffect(() => {
    if (kind === 'delete') requestPreview('');
  }, [kind, requestPreview]);

  const parsedUpdate = useMemo(() => {
    const trimmed = update.trim();
    // Pipelines are checked by main; the editor marks document syntax errors.
    if (trimmed === '' || trimmed.startsWith('[')) return null;
    const parsed = parseQueryDocument(update);
    return parsed.ok ? null : parsed.error;
  }, [update]);
  const problems = parsedUpdate
    ? [{ error: parsedUpdate, message: syntaxErrorText(parsedUpdate, update) }]
    : [];

  const shown = preview.data;
  const step = run.isPending
    ? 'running'
    : run.isSuccess || run.isError
      ? 'done'
      : shown
        ? 'preview'
        : 'compose';
  const anythingChanged = run.isSuccess || run.isError;
  const confirmed = !shown?.wholeCollection || confirmation === target.collection;
  const requestRun = () => {
    if (shown && confirmed && !run.isPending) run.mutate(shown);
  };
  const requestPreviewOf = (text: string) => {
    if (text.trim() !== '' && !preview.isPending) preview.mutate(text);
  };

  const title = t(
    kind === 'update'
      ? 'edit.bulk.updateTitle'
      : selected
        ? 'edit.bulk.deleteSelectedTitle'
        : 'edit.bulk.deleteTitle',
  );
  const close = () => {
    if (step !== 'running') onClose(anythingChanged);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      size="lg"
      title={title}
      footer={
        <div className="ml-auto flex gap-2">
          {step === 'compose' && (
            <>
              <Button variant="secondary" onClick={close}>
                {t('edit.document.cancel')}
              </Button>
              <Button
                onClick={() => requestPreviewOf(update)}
                disabled={update.trim() === '' || problems.length > 0 || preview.isPending}
              >
                {preview.isPending ? t('edit.bulk.previewing') : t('edit.bulk.preview')}
              </Button>
            </>
          )}
          {step === 'preview' && (
            <>
              {kind === 'update' && (
                <Button variant="secondary" onClick={() => preview.reset()}>
                  {t('edit.bulk.back')}
                </Button>
              )}
              <Button variant="secondary" onClick={close}>
                {t('edit.document.cancel')}
              </Button>
              <Button
                variant="danger"
                onClick={requestRun}
                disabled={!confirmed || shown?.matched === 0}
              >
                {t(kind === 'update' ? 'edit.bulk.runUpdate' : 'edit.bulk.runDelete')}
              </Button>
            </>
          )}
          {step === 'running' && (
            <Button variant="secondary" onClick={stop} disabled={stopping}>
              {stopping ? t('edit.bulk.stopping') : t('edit.bulk.stop')}
            </Button>
          )}
          {step === 'done' && <Button onClick={close}>{t('edit.bulk.close')}</Button>}
        </div>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <p>
          <span className="font-medium">{t('edit.bulk.filter')}: </span>
          {filter.trim() === '' ? (
            <span className="text-warning">
              {t('edit.bulk.noFilter', { collection: target.collection })}
            </span>
          ) : (
            <code className="font-mono text-xs">{filter}</code>
          )}
        </p>
        {kind === 'update' && step === 'compose' && (
          <div className="flex flex-col gap-1">
            <span className="font-medium">{t('edit.bulk.updateLabel')}</span>
            <QueryEditor
              search
              value={update}
              onChange={setUpdate}
              onRun={() => requestPreviewOf(update)}
              label={t('edit.bulk.updateLabel')}
              placeholder={UPDATE_PLACEHOLDER}
              problems={problems}
              autoBraces
              minLines={4}
              maxLines={12}
              lineNumbers
            />
            <span className="text-xs text-muted">{t('edit.bulk.updateHint')}</span>
          </div>
        )}
        {kind === 'update' && step !== 'compose' && (
          <p>
            <span className="font-medium">{t('edit.bulk.updateLabel')}: </span>
            <code className="font-mono text-xs">{update}</code>
          </p>
        )}
        {preview.isPending && kind === 'delete' && (
          <p role="status" className="text-muted">
            {t('edit.bulk.previewing')}
          </p>
        )}
        {preview.isError && (
          <p role="alert" className="text-danger">
            {errorMessage(preview.error)}
          </p>
        )}
        {shown && <PreviewSummary preview={shown} />}
        {shown && step === 'preview' && shown.wholeCollection && (
          <Field label={t('edit.bulk.confirmLabel', { collection: target.collection })}>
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
        {run.isSuccess && <RunResult kind={kind} result={run.data} />}
        {run.isError && (
          <p role="alert" className="text-danger">
            {errorMessage(run.error)}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function PreviewSummary({ preview }: { preview: BulkPreviewResponse }) {
  const { matched, total, samples } = preview;
  return (
    <div className="flex flex-col gap-2" data-testid="bulk-preview">
      <p role="status">
        {matched === null
          ? t('edit.bulk.matchesUnknown')
          : t(matched === 1 ? 'edit.bulk.matchesOne' : 'edit.bulk.matches', {
              count: formatCount(matched),
            })}
        {total !== null && ` ${t('edit.bulk.total', { total: formatCount(total) })}`}
      </p>
      {samples.length > 0 && (
        <>
          <span className="text-xs text-muted">{t('edit.bulk.samples')}</span>
          <ul className="flex flex-col gap-1 rounded border border-border bg-sidebar p-2 font-mono text-xs">
            {samples.map((sample, i) => (
              <li key={i} className="truncate">
                {inlineLiteralText(parseCanonical(sample))}
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="text-xs text-warning">{t('edit.bulk.noUndo')}</p>
    </div>
  );
}

function RunResult({ kind, result }: { kind: BulkKind; result: BulkRunResponse }) {
  const counts = { matched: formatCount(result.matched), changed: formatCount(result.changed) };
  return (
    <p role="status" className="font-medium text-success">
      {t(kind === 'update' ? 'edit.bulk.updated' : 'edit.bulk.deleted', counts)}
    </p>
  );
}
