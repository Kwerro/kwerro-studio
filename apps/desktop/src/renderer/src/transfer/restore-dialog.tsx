// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useState } from 'react';
import type {
  ConflictMode,
  JobInfo,
  JobReport,
  RestoreChooseResponse,
  RestoreForm,
  RestorePreviewResponse,
} from '@burrowly/shared';
import { Button, Checkbox, Dialog, Field, Input, RadioGroup, Select } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { formatBytes, formatCount } from '../format';
import { t } from '../i18n';
import { faultWords, isFinished, place } from './import-model';
import { JobProgress } from './import-report';
import {
  ACTION_WORDS,
  LEFT_OUT_WORDS,
  NOTE_WORDS,
  STATE_WORDS,
  TYPE_WORDS,
  leftSomeAsTheyWere,
  restoreOutcomeKey,
} from './restore-model';
import type { RestoreTarget } from './restore-store';

export interface RestoreDialogProps {
  /** Null when the dialog was opened on a job, with no choices to make. */
  target: RestoreTarget | null;
  job: JobInfo | null;
  onStarted: (job: JobInfo) => void;
  onDismiss: (jobId: string) => void;
  onClose: () => void;
}

type Source = NonNullable<RestoreChooseResponse['source']>;

const MODE_HINTS = {
  stop: 'restore.stopHint',
  skip: 'restore.skipHint',
  replace: 'restore.replaceHint',
  merge: 'restore.mergeHint',
} as const;

function description(target: RestoreTarget | null, job: JobInfo | null): string | undefined {
  const database = target ? target.database : (job?.database ?? null);
  const collection = target ? target.collection : (job?.collection ?? null);
  if (database === null) return t('restore.descriptionConnection');
  if (collection === null) return t('restore.descriptionDatabase', { database });
  return t('restore.descriptionCollection', { namespace: `${database}.${collection}` });
}

/**
 * Restores a dump, in steps: choose it, say where it goes and how, see what
 * happens to each collection, then run. Replacing stored data needs its
 * name typed. A restore does not depend on this dialog: closing it leaves
 * the job going, and the sidebar brings it back.
 */
export function RestoreDialog({ target, job, onStarted, onDismiss, onClose }: RestoreDialogProps) {
  const [form, setForm] = useState<RestoreForm>('archive');
  const [source, setSource] = useState<Source | null>(null);
  const [sourceDatabase, setSourceDatabase] = useState<string | null>(null);
  const [database, setDatabase] = useState(target?.database ?? '');
  const [replace, setReplace] = useState(false);
  const [mode, setMode] = useState<ConflictMode>('skip');
  const [bypassValidation, setBypassValidation] = useState(false);
  const [preview, setPreview] = useState<RestorePreviewResponse | null>(null);
  const [removeLeftovers, setRemoveLeftovers] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState<'choosing' | 'previewing' | 'starting' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [report, setReport] = useState<JobReport | null>(null);

  const finishedId = job && isFinished(job) ? job.jobId : null;
  useEffect(() => {
    if (!finishedId) return;
    let live = true;
    void window.burrowly.jobs
      .result({ jobId: finishedId })
      .then((result) => {
        if (live) setReport(result.report);
      })
      .catch((error: unknown) => {
        if (live) setProblem(errorMessage(error));
      });
    return () => {
      live = false;
    };
  }, [finishedId]);

  const choose = async () => {
    setBusy('choosing');
    setProblem(null);
    try {
      const { source: chosen } = await window.burrowly.restore.choose({ form });
      if (chosen) {
        const first = chosen.databases[0] ?? null;
        setSource(chosen);
        setSourceDatabase(first);
        // A connection's restore goes to a database of the dump's name, unless another is typed.
        if (target?.database === null && database === '' && first !== null) setDatabase(first);
      }
    } catch (error: unknown) {
      // What was chosen before is no longer what the user means to restore.
      setSource(null);
      setProblem(errorMessage(error));
    }
    setBusy(null);
  };

  const showPreview = async () => {
    if (!target || !source) return;
    setBusy('previewing');
    setProblem(null);
    try {
      setPreview(
        await window.burrowly.restore.preview({
          sourceId: source.sourceId,
          connectionId: target.connectionId,
          sourceDatabase,
          database,
          collection: target.collection,
          mode,
          replace,
          bypassValidation,
        }),
      );
      setConfirmation('');
      setRemoveLeftovers(false);
    } catch (error: unknown) {
      setProblem(errorMessage(error));
    }
    setBusy(null);
  };

  const run = async () => {
    if (!preview) return;
    setBusy('starting');
    setProblem(null);
    try {
      const started = await window.burrowly.restore.run({
        previewId: preview.previewId,
        confirmation: preview.needsConfirmation ? confirmation : null,
        removeLeftovers,
      });
      onStarted(started.job);
    } catch (error: unknown) {
      // The preview may be gone, or the dump changed: what was shown can no longer run.
      setPreview(null);
      setProblem(errorMessage(error));
    }
    setBusy(null);
  };

  const stop = () => {
    if (job) void window.burrowly.jobs.cancel({ jobId: job.jobId }).catch(() => undefined);
  };

  const close = () => {
    if (job && isFinished(job)) onDismiss(job.jobId);
    onClose();
  };

  const waiting = busy !== null;
  const confirmed = !preview?.needsConfirmation || confirmation === preview.confirmationName;
  const closeButton = (
    <Button variant="secondary" onClick={close}>
      {t('restore.close')}
    </Button>
  );

  const footer = job ? (
    isFinished(job) ? (
      <Button onClick={close}>{t('restore.close')}</Button>
    ) : (
      <>
        <Button variant="secondary" disabled={job.state === 'cancelling'} onClick={stop}>
          {t('restore.stop')}
        </Button>
        <Button variant="secondary" onClick={onClose}>
          {t('restore.hide')}
        </Button>
      </>
    )
  ) : preview ? (
    <>
      <Button
        variant={preview.needsConfirmation ? 'danger' : 'primary'}
        disabled={waiting || !confirmed}
        onClick={() => void run()}
      >
        {t('restore.run')}
      </Button>
      <Button variant="secondary" disabled={waiting} onClick={() => setPreview(null)}>
        {t('restore.back')}
      </Button>
      {closeButton}
    </>
  ) : (
    <>
      {source && (
        <Button disabled={waiting || database === ''} onClick={() => void showPreview()}>
          {t('restore.preview')}
        </Button>
      )}
      {closeButton}
    </>
  );

  const describedAs = description(target, job);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open) return;
        if (job && !isFinished(job)) onClose();
        else close();
      }}
      size="lg"
      title={t('restore.title')}
      {...(describedAs !== undefined && { description: describedAs })}
      footer={footer}
    >
      <div className="flex flex-col gap-4">
        {job ? (
          !isFinished(job) ? (
            <JobProgress job={job} />
          ) : report ? (
            <RestoreResult job={job} report={report} />
          ) : (
            !problem && (
              <p role="status" className="text-sm text-muted">
                {t('restore.loadingReport')}
              </p>
            )
          )
        ) : preview ? (
          <PreviewStep
            preview={preview}
            sourceName={source?.name ?? ''}
            database={database}
            removeLeftovers={removeLeftovers}
            onRemoveLeftovers={setRemoveLeftovers}
            confirmation={confirmation}
            onConfirmation={setConfirmation}
          />
        ) : (
          <>
            <RadioGroup
              legend={t('restore.form')}
              value={form}
              onChange={(next) => {
                setForm(next);
                setSource(null);
              }}
              options={[
                { value: 'archive', label: t('restore.archive'), disabled: waiting },
                { value: 'directory', label: t('restore.directory'), disabled: waiting },
              ]}
            />
            <p className="text-xs text-muted">
              {t(form === 'archive' ? 'restore.archiveHint' : 'restore.directoryHint')}
            </p>
            <div className="flex items-center gap-3">
              <Button variant="secondary" disabled={waiting} onClick={() => void choose()}>
                {t('restore.choose')}
              </Button>
              {source && <p className="min-w-0 text-sm break-all">{source.name}</p>}
            </div>
            {busy === 'choosing' && (
              <p role="status" className="text-sm text-muted">
                {t('restore.reading')}
              </p>
            )}
            {source && (
              <>
                {source.databases.length > 1 && (
                  <Field label={t('restore.sourceDatabase')} className="w-72">
                    {(control) => (
                      <Select
                        {...control}
                        value={sourceDatabase ?? ''}
                        disabled={waiting}
                        onChange={(event) => setSourceDatabase(event.target.value)}
                      >
                        {source.databases.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                )}
                {target?.database === null && (
                  <Field label={t('restore.targetDatabase')} className="w-72">
                    {(control) => (
                      <Input
                        {...control}
                        value={database}
                        autoComplete="off"
                        spellCheck={false}
                        disabled={waiting}
                        onChange={(event) => setDatabase(event.target.value)}
                      />
                    )}
                  </Field>
                )}
                <Checkbox
                  label={t('restore.replace')}
                  hint={t('restore.replaceCollectionsHint')}
                  checked={replace}
                  disabled={waiting}
                  onChange={(event) => setReplace(event.target.checked)}
                />
                <RadioGroup
                  legend={t('restore.conflict')}
                  value={mode}
                  onChange={setMode}
                  options={[
                    { value: 'stop', label: t('import.stopMode'), disabled: waiting },
                    { value: 'skip', label: t('import.skipMode'), disabled: waiting },
                    { value: 'replace', label: t('import.replaceMode'), disabled: waiting },
                    { value: 'merge', label: t('import.mergeMode'), disabled: waiting },
                  ]}
                />
                <p className="text-xs text-muted">{t(MODE_HINTS[mode])}</p>
                <Checkbox
                  label={t('import.bypassValidation')}
                  hint={t('import.bypassValidationHint')}
                  checked={bypassValidation}
                  disabled={waiting}
                  onChange={(event) => setBypassValidation(event.target.checked)}
                />
              </>
            )}
          </>
        )}
        {busy === 'previewing' && (
          <p role="status" className="text-sm text-muted">
            {t('restore.previewing')}
          </p>
        )}
        {problem && (
          <p role="alert" className="text-sm text-danger">
            {problem}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function PreviewStep({
  preview,
  sourceName,
  database,
  removeLeftovers,
  onRemoveLeftovers,
  confirmation,
  onConfirmation,
}: {
  preview: RestorePreviewResponse;
  sourceName: string;
  database: string;
  removeLeftovers: boolean;
  onRemoveLeftovers: (remove: boolean) => void;
  confirmation: string;
  onConfirmation: (text: string) => void;
}) {
  const { collections, leftOut, leftOutCount, leftovers, needsConfirmation, confirmationName } =
    preview;
  return (
    <>
      <p className="text-sm break-all">
        {t('restore.from', {
          source: sourceName,
          sourceDatabase: preview.sourceDatabase,
          database,
        })}
      </p>
      <section aria-label={t('restore.collections')} className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('restore.collections')}</h3>
        <ul className="flex max-h-72 flex-col gap-2 overflow-y-auto text-sm">
          {collections.map(({ name, type, action, bytes, indexes, notes }) => {
            const kind = TYPE_WORDS[type];
            return (
              <li key={name} data-testid="restore-collection" className="flex flex-col gap-0.5">
                <p className="break-all">
                  <span className="font-medium">{name}</span>
                  {kind && <span className="text-muted"> ({t(kind)})</span>}:{' '}
                  <span className={action === 'replace' ? 'text-danger' : undefined}>
                    {t(ACTION_WORDS[action])}
                  </span>
                  {bytes !== null && action !== 'keep' && (
                    <span className="text-muted"> · {formatBytes(bytes)}</span>
                  )}
                  {indexes > 0 && (
                    <span className="text-muted">
                      {' '}
                      · {t('restore.indexes', { count: formatCount(indexes) })}
                    </span>
                  )}
                </p>
                {notes.length > 0 && (
                  <ul className="flex flex-col gap-0.5 pl-3 text-xs text-warning">
                    {notes.map((note) => (
                      <li key={note}>{t(NOTE_WORDS[note])}</li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </section>
      {leftOutCount > 0 && (
        <section aria-label={t('restore.leftOut')} className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">{t('restore.leftOut')}</h3>
          <ul className="flex max-h-40 flex-col gap-0.5 overflow-y-auto text-xs">
            {leftOut.map(({ name, reason }, at) => (
              <li key={at} className="break-all">
                {name}: {t(LEFT_OUT_WORDS[reason])}
              </li>
            ))}
          </ul>
          {leftOutCount > leftOut.length && (
            <p className="text-xs text-muted">
              {t('restore.moreLeftOut', { count: formatCount(leftOutCount - leftOut.length) })}
            </p>
          )}
        </section>
      )}
      {leftovers.length > 0 && (
        <Checkbox
          label={t('restore.removeLeftovers', { count: formatCount(leftovers.length) })}
          hint={t('restore.removeLeftoversHint')}
          checked={removeLeftovers}
          onChange={(event) => onRemoveLeftovers(event.target.checked)}
        />
      )}
      {needsConfirmation && (
        <Field label={t('restore.confirmName', { name: confirmationName })}>
          {(control) => (
            <Input
              {...control}
              value={confirmation}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => onConfirmation(event.target.value)}
            />
          )}
        </Field>
      )}
    </>
  );
}

/** How a restore ended, collection by collection. */
function RestoreResult({ job, report }: { job: JobInfo; report: JobReport }) {
  const { written, failed, failures, message } = report;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p role={job.state === 'failed' ? 'alert' : 'status'}>
        {t(restoreOutcomeKey(job, report), {
          count: formatCount(written),
          failed: formatCount(failed),
        })}
      </p>
      {message && <p className={job.state === 'failed' ? 'text-danger' : undefined}>{message}</p>}
      {leftSomeAsTheyWere(report) && <p>{t('restore.asTheyWere')}</p>}
      {report.collections && report.collections.length > 0 && (
        <ul aria-label={t('restore.collections')} className="flex flex-col gap-0.5 text-xs">
          {report.collections.map((collection) => (
            <li key={collection.name} data-testid="restored-collection" className="break-all">
              {collection.name}: {t(STATE_WORDS[collection.state])}
              {collection.state !== 'kept' &&
                ` · ${t('restore.counts', {
                  written: formatCount(collection.written),
                  skipped: formatCount(collection.skipped),
                  failed: formatCount(collection.failed),
                })}`}
              {collection.indexesFailed > 0 &&
                ` · ${t('restore.indexesFailed', { count: formatCount(collection.indexesFailed) })}`}
            </li>
          ))}
        </ul>
      )}
      {failures.length > 0 && (
        <ul aria-label={t('import.faults')} className="flex flex-col gap-0.5 text-xs">
          {failures.map((fault, at) => {
            const words = faultWords(fault.code);
            return (
              <li key={at} className="break-all">
                {fault.collection ? `${fault.collection}, ` : ''}
                {place(fault)}: {words ? t(words) : fault.code}
              </li>
            );
          })}
        </ul>
      )}
      {failed > failures.length && (
        <p className="text-xs text-muted">
          {t('import.moreFaults', { count: formatCount(failed - failures.length) })}
        </p>
      )}
    </div>
  );
}
