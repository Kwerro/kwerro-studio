// SPDX-License-Identifier: GPL-3.0-or-later

import { useRef, useState } from 'react';
import type {
  ConflictMode,
  CsvDelimiter,
  ImportChooseFileResponse,
  ImportFormat,
  ImportInspectResponse,
  ImportPreviewResponse,
  ImportRead,
  JobInfo,
  JobReport,
} from '@burrowly/shared';
import { Button, Checkbox, Dialog, Field, Input, RadioGroup, Select } from '@burrowly/ui';
import { exportFields, type FieldRow } from '../browse/export-fields';
import { errorMessage } from '../error-message';
import { formatBytes, formatCount } from '../format';
import { t } from '../i18n';
import { ColumnMapping, FieldMapping } from './import-mapping';
import {
  clashingRows,
  columnRows,
  importColumns,
  isFinished,
  lacksId,
  pathRows,
  type ColumnRow,
} from './import-model';
import { FaultList, JobProgress, JobResult } from './import-report';
import type { ImportJobTarget } from './use-import-job';

export interface ImportDialogProps {
  target: ImportJobTarget;
  /** The tab's import of this collection, when there is one. */
  job: JobInfo | null;
  report: JobReport | null;
  onStarted: (job: JobInfo) => void;
  onDismiss: (jobId: string) => void;
  onClose: () => void;
}

type Source = NonNullable<ImportChooseFileResponse['source']>;

/** How the file is read: the choices that make main look at it again. */
interface Reading {
  format: ImportFormat | null;
  delimiter: CsvDelimiter | null;
  header: boolean;
  ownExport: boolean;
}

const FIRST_READING: Reading = { format: null, delimiter: null, header: true, ownExport: false };

const MODE_HINTS = {
  stop: 'import.stopHint',
  skip: 'import.skipHint',
  replace: 'import.replaceHint',
  merge: 'import.mergeHint',
} as const;

const DELIMITERS = [
  { value: ',', label: 'import.delimiter.comma' },
  { value: ';', label: 'import.delimiter.semicolon' },
  { value: '\t', label: 'import.delimiter.tab' },
  { value: '|', label: 'import.delimiter.pipe' },
] as const;

/**
 * Imports a file into a collection, in steps: choose it, say how to read it,
 * see the first documents as they would be written, then run. A running
 * import does not depend on this dialog: closing it leaves the job going, and
 * the tab's button brings it back. A check writes nothing, so it just stops.
 */
export function ImportDialog({
  target,
  job,
  report,
  onStarted,
  onDismiss,
  onClose,
}: ImportDialogProps) {
  const [source, setSource] = useState<Source | null>(null);
  const [reading, setReading] = useState<Reading>(FIRST_READING);
  const [inspected, setInspected] = useState<ImportInspectResponse | null>(null);
  const [columns, setColumns] = useState<ColumnRow[]>([]);
  const [fields, setFields] = useState<FieldRow[]>([]);
  const [original, setOriginal] = useState<FieldRow[]>([]);
  const [mode, setMode] = useState<ConflictMode>('skip');
  const [bypassValidation, setBypassValidation] = useState(false);
  const [preview, setPreview] = useState<ImportPreviewResponse | null>(null);
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState<'choosing' | 'inspecting' | 'previewing' | 'starting' | null>(
    null,
  );
  const [problem, setProblem] = useState<string | null>(null);
  // Only the last look at the file counts: an earlier one may answer after it.
  const lastLook = useRef(0);

  const inspect = async (sourceId: string, next: Reading) => {
    const look = ++lastLook.current;
    setReading(next);
    setBusy('inspecting');
    setProblem(null);
    try {
      const result = await window.burrowly.import.inspect({ sourceId, ...next });
      if (look !== lastLook.current) return;
      const rows = pathRows(result.fields);
      setInspected(result);
      setColumns(result.csv ? columnRows(result.csv) : []);
      setFields(rows);
      setOriginal(rows);
    } catch (error: unknown) {
      if (look !== lastLook.current) return;
      setInspected(null);
      setProblem(errorMessage(error));
    }
    setBusy(null);
  };

  const chooseFile = async () => {
    setBusy('choosing');
    setProblem(null);
    try {
      const { source: chosen } = await window.burrowly.import.chooseFile({});
      setBusy(null);
      if (!chosen) return;
      setSource(chosen);
      setInspected(null);
      setPreview(null);
      await inspect(chosen.sourceId, FIRST_READING);
    } catch (error: unknown) {
      setBusy(null);
      setProblem(errorMessage(error));
    }
  };

  const readAgain = (change: Partial<Reading>) => {
    if (source) void inspect(source.sourceId, { ...reading, ...change });
  };

  const csv = inspected?.format === 'csv';
  const rows = csv ? columns : fields;
  const clash = clashingRows(rows).size > 0;
  const nothingChosen = csv && !columns.some(({ included }) => included);
  const noId = inspected !== null && lacksId(rows);

  const showPreview = async () => {
    if (!source || !inspected) return;
    const read: ImportRead = {
      format: inspected.format,
      delimiter: inspected.csv?.delimiter ?? ',',
      header: reading.header,
      ownExport: reading.ownExport,
      columns: csv ? importColumns(columns) : [],
      fields: csv ? [] : (exportFields(fields, original) ?? []),
    };
    setBusy('previewing');
    setProblem(null);
    try {
      setPreview(
        await window.burrowly.import.preview({
          ...target,
          sourceId: source.sourceId,
          read,
          mode,
          bypassValidation,
        }),
      );
      setConfirmation('');
    } catch (error: unknown) {
      setProblem(errorMessage(error));
    }
    setBusy(null);
  };

  const run = async (check: boolean) => {
    if (!preview) return;
    setBusy('starting');
    setProblem(null);
    try {
      const started = await window.burrowly.import.run({
        previewId: preview.previewId,
        confirmation: preview.needsConfirmation ? confirmation : null,
        check,
      });
      onStarted(started.job);
    } catch (error: unknown) {
      // The preview may be gone, or the file changed: what was shown can no longer run.
      setPreview(null);
      setProblem(errorMessage(error));
    }
    setBusy(null);
  };

  const stop = () => {
    if (job) void window.burrowly.jobs.cancel({ jobId: job.jobId }).catch(() => undefined);
  };

  const close = () => {
    if (job && !isFinished(job) && job.kind === 'check') stop();
    if (job && (isFinished(job) || job.kind === 'check')) onDismiss(job.jobId);
    onClose();
  };

  const backToPreview = () => {
    if (job) onDismiss(job.jobId);
  };

  const confirmed = !preview?.needsConfirmation || confirmation === target.collection;
  const waiting = busy !== null;
  const namespace = `${target.database}.${target.collection}`;
  const closeButton = (
    <Button variant="secondary" onClick={close}>
      {t('import.close')}
    </Button>
  );

  const footer = job ? (
    isFinished(job) ? (
      <>
        {job.kind === 'check' && preview && (
          <Button onClick={backToPreview}>{t('import.backToPreview')}</Button>
        )}
        {closeButton}
      </>
    ) : (
      <>
        <Button variant="secondary" disabled={job.state === 'cancelling'} onClick={stop}>
          {t('import.stop')}
        </Button>
        {job.kind === 'import' && (
          <Button variant="secondary" onClick={onClose}>
            {t('import.hide')}
          </Button>
        )}
      </>
    )
  ) : preview ? (
    <>
      <Button
        variant={preview.needsConfirmation ? 'danger' : 'primary'}
        disabled={waiting || !confirmed}
        onClick={() => void run(false)}
      >
        {t('import.run')}
      </Button>
      <Button variant="secondary" disabled={waiting} onClick={() => void run(true)}>
        {t('import.check')}
      </Button>
      <Button variant="secondary" disabled={waiting} onClick={() => setPreview(null)}>
        {t('import.back')}
      </Button>
      {closeButton}
    </>
  ) : (
    <>
      {inspected && (
        <Button disabled={waiting || clash || nothingChosen} onClick={() => void showPreview()}>
          {t('import.preview')}
        </Button>
      )}
      {closeButton}
    </>
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open) return;
        if (job?.kind === 'import' && !isFinished(job)) onClose();
        else close();
      }}
      size="lg"
      title={t('import.title')}
      description={t('import.description', { namespace })}
      footer={footer}
    >
      <div className="flex flex-col gap-4">
        {job ? (
          isFinished(job) ? (
            report ? (
              <JobResult job={job} report={report} />
            ) : (
              <p role="status" className="text-sm text-muted">
                {t('import.loadingReport')}
              </p>
            )
          ) : (
            <JobProgress job={job} />
          )
        ) : preview ? (
          <PreviewStep
            preview={preview}
            mode={mode}
            collection={target.collection}
            noId={noId}
            confirmation={confirmation}
            onConfirmation={setConfirmation}
          />
        ) : (
          <>
            <div className="flex items-center gap-3">
              <Button variant="secondary" disabled={waiting} onClick={() => void chooseFile()}>
                {t('import.chooseFile')}
              </Button>
              {source && (
                <p className="min-w-0 text-sm break-all">
                  {source.name} ({formatBytes(source.size)})
                </p>
              )}
            </div>
            {busy === 'inspecting' && (
              <p role="status" className="text-sm text-muted">
                {t('import.inspecting')}
              </p>
            )}
            {inspected && (
              <>
                <RadioGroup
                  legend={t('import.format')}
                  value={inspected.format}
                  onChange={(format) => readAgain({ format, delimiter: null })}
                  options={[
                    { value: 'json', label: 'JSON', disabled: waiting },
                    { value: 'csv', label: 'CSV', disabled: waiting },
                    { value: 'bson', label: 'BSON', disabled: waiting },
                  ]}
                />
                {inspected.csv && (
                  <div className="flex flex-col gap-2">
                    <Field label={t('import.delimiter')} className="w-48">
                      {(control) => (
                        <Select
                          {...control}
                          value={inspected.csv?.delimiter}
                          disabled={waiting}
                          onChange={(event) =>
                            readAgain({ delimiter: event.target.value as CsvDelimiter })
                          }
                        >
                          {DELIMITERS.map(({ value, label }) => (
                            <option key={value} value={value}>
                              {t(label)}
                            </option>
                          ))}
                        </Select>
                      )}
                    </Field>
                    <Checkbox
                      label={t('import.header')}
                      checked={reading.header}
                      disabled={waiting}
                      onChange={(event) => readAgain({ header: event.target.checked })}
                    />
                    <Checkbox
                      label={t('import.ownExport')}
                      hint={t('import.ownExportHint')}
                      checked={reading.ownExport}
                      disabled={waiting}
                      onChange={(event) => readAgain({ ownExport: event.target.checked })}
                    />
                  </div>
                )}
                {csv ? (
                  <ColumnMapping rows={columns} onChange={setColumns} />
                ) : (
                  fields.length > 0 && <FieldMapping rows={fields} onChange={setFields} />
                )}
                {inspected.format === 'bson' && (
                  <p className="text-xs text-muted">
                    {t(
                      exportFields(fields, original) ? 'import.bsonMappedHint' : 'import.bsonHint',
                    )}
                  </p>
                )}
                {nothingChosen && (
                  <p role="alert" className="text-sm text-danger">
                    {t('import.noColumns')}
                  </p>
                )}
                <FaultList
                  faults={[...inspected.faults, ...(inspected.fatal ? [inspected.fatal] : [])]}
                />
                <RadioGroup
                  legend={t('import.conflict')}
                  value={mode}
                  onChange={setMode}
                  options={[
                    { value: 'stop', label: t('import.stopMode') },
                    { value: 'skip', label: t('import.skipMode') },
                    { value: 'replace', label: t('import.replaceMode') },
                    { value: 'merge', label: t('import.mergeMode') },
                  ]}
                />
                <p className="text-xs text-muted">{t(MODE_HINTS[mode])}</p>
                <Checkbox
                  label={t('import.bypassValidation')}
                  hint={t('import.bypassValidationHint')}
                  checked={bypassValidation}
                  onChange={(event) => setBypassValidation(event.target.checked)}
                />
              </>
            )}
          </>
        )}
        {busy === 'previewing' && (
          <p role="status" className="text-sm text-muted">
            {t('import.previewing')}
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
  mode,
  collection,
  noId,
  confirmation,
  onConfirmation,
}: {
  preview: ImportPreviewResponse;
  mode: ConflictMode;
  collection: string;
  noId: boolean;
  confirmation: string;
  onConfirmation: (text: string) => void;
}) {
  const { documents, faults, fatal, target, needsConfirmation } = preview;
  return (
    <>
      <p className="text-sm">
        {target.exists
          ? target.documents === null
            ? t('import.targetExists')
            : t('import.targetCount', { count: formatCount(target.documents) })
          : t('import.targetNew')}{' '}
        {t(MODE_HINTS[mode])}
      </p>
      {noId && <p className="text-sm text-warning">{t('import.noIdWarning')}</p>}
      <section aria-label={t('import.firstDocuments')} className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('import.firstDocuments')}</h3>
        {documents.length === 0 ? (
          <p className="text-sm text-muted">{t('import.noDocuments')}</p>
        ) : (
          <ol className="flex max-h-72 flex-col gap-1 overflow-y-auto">
            {documents.map(({ document, text, truncated }) => (
              <li key={document}>
                <pre className="rounded bg-bg p-2 font-mono text-xs break-all whitespace-pre-wrap">
                  {text}
                  {truncated && '…'}
                </pre>
              </li>
            ))}
          </ol>
        )}
      </section>
      <FaultList faults={[...faults, ...(fatal ? [fatal] : [])]} />
      {needsConfirmation && (
        <Field label={t('import.confirmName', { collection })}>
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
