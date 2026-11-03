// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { PipelineWritePreviewResponse } from '@burrowly/shared';
import { Button, Dialog, Field, Input } from '@burrowly/ui';
import type { CollectionTab } from '../browse/store';
import { errorMessage } from '../error-message';
import { formatCount } from '../format';
import { t } from '../i18n';

/**
 * Runs a pipeline that ends in `$out` or `$merge`. Nothing runs before main
 * says where it writes and how much (the preview changes nothing) and the
 * user confirms; replacing a collection with `$out` needs its name typed.
 * A running pipeline can be stopped.
 */
export function PipelineWriteDialog({
  tab,
  pipeline,
  script,
  collection = tab.collection,
  onClose,
}: {
  tab: CollectionTab;
  /** The enabled stages as text, the write last. */
  pipeline: string;
  /** A Script-mode `aggregate([…], options)` as written; main reads it in place of `pipeline`. */
  script?: string;
  /** The collection the pipeline runs on, when not the tab's (a script may name another). */
  collection?: string;
  /** Called when the dialog closes; `changed` says whether anything may have been written. */
  onClose: (changed: boolean) => void;
}) {
  const [confirmation, setConfirmation] = useState('');
  const requestId = useRef<string | null>(null);
  const [stopping, setStopping] = useState(false);

  const preview = useMutation({
    mutationFn: () =>
      window.burrowly.edit.pipelinePreview({
        connectionId: tab.connectionId,
        database: tab.database,
        collection,
        pipeline,
        ...(script !== undefined && { script }),
      }),
  });
  const run = useMutation({
    mutationFn: (shown: PipelineWritePreviewResponse) => {
      const id = crypto.randomUUID();
      requestId.current = id;
      return window.burrowly.edit.pipelineRun({
        previewId: shown.previewId,
        requestId: id,
        ...(shown.replaces && { confirmation }),
      });
    },
  });
  const { mutate: requestPreview } = preview;
  useEffect(() => requestPreview(), [requestPreview]);

  const shown = preview.data;
  const step = run.isPending
    ? 'running'
    : run.isSuccess || run.isError
      ? 'done'
      : shown
        ? 'confirm'
        : 'preview';
  const confirmed = !shown?.replaces || confirmation === shown.target.collection;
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
    if (step !== 'running') onClose(run.isSuccess || run.isError);
  };
  /** The target, with its database when that is not the tab's. */
  const where = (target: { database: string; collection: string }) =>
    target.database === tab.database
      ? target.collection
      : `${target.database}.${target.collection}`;

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      size="lg"
      title={t('aggregate.write.title')}
      footer={
        <div className="ml-auto flex gap-2">
          {(step === 'preview' || step === 'confirm') && (
            <Button variant="secondary" onClick={close}>
              {t('edit.document.cancel')}
            </Button>
          )}
          {step === 'confirm' && shown && (
            <Button
              variant={shown.replaces ? 'danger' : 'primary'}
              onClick={requestRun}
              disabled={!confirmed}
            >
              {t('aggregate.write.run', { target: where(shown.target) })}
            </Button>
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
      <div className="flex flex-col gap-3 text-sm" data-testid="pipeline-write">
        {preview.isPending && (
          <p role="status" className="text-muted">
            {t('aggregate.write.previewing')}
          </p>
        )}
        {preview.isError && (
          <p role="alert" className="text-danger">
            {errorMessage(preview.error)}
          </p>
        )}
        {shown && <WriteSummary preview={shown} target={where(shown.target)} />}
        {shown && step === 'confirm' && shown.replaces && (
          <Field label={t('aggregate.write.confirmLabel', { collection: shown.target.collection })}>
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
        {run.isSuccess && (
          <p role="status" className="font-medium text-success">
            {run.data.targetCount === null
              ? t('aggregate.write.doneUnknown', { target: where(run.data.target) })
              : t('aggregate.write.done', {
                  target: where(run.data.target),
                  count: formatCount(run.data.targetCount),
                })}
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

export function WriteSummary({
  preview,
  target,
}: {
  preview: Omit<PipelineWritePreviewResponse, 'previewId'>;
  target: string;
}) {
  const { operator, targetExists, targetCount, output, replaces } = preview;
  let what: string;
  if (operator === '$out') {
    what = !targetExists
      ? t('aggregate.write.outNew', { target })
      : targetCount === null
        ? t('aggregate.write.outReplacesUnknown', { target })
        : t('aggregate.write.outReplaces', { target, count: formatCount(targetCount) });
  } else {
    what = !targetExists
      ? t('aggregate.write.mergeNew', { target })
      : t('aggregate.write.merge', { target });
  }
  return (
    <div className="flex flex-col gap-2">
      <p className={replaces ? 'text-warning' : undefined}>{what}</p>
      <p role="status">
        {output === null
          ? t('aggregate.write.outputUnknown')
          : t(output === 1 ? 'aggregate.write.outputOne' : 'aggregate.write.output', {
              count: formatCount(output),
            })}
      </p>
      <p className="text-xs text-warning">{t('aggregate.write.noUndo')}</p>
    </div>
  );
}
