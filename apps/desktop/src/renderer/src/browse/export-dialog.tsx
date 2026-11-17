// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState } from 'react';
import { checkFieldPaths, type EJsonMode } from '@burrowly/core';
import type { ExportFormat, ExportJsonMode, ExportRequest, SchemaField } from '@burrowly/shared';
import { Button, Checkbox, Dialog, Input, RadioGroup } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { formatCount } from '../format';
import { t } from '../i18n';
import { exportFields, fieldRows, moved, type FieldRow } from './export-fields';

/** What to export: a collection of the tab's database and the query (or pipeline) shown. */
export type ExportSource = Pick<
  ExportRequest,
  'connectionId' | 'database' | 'collection' | 'query' | 'sort' | 'pipeline'
>;

export interface ExportDialogProps {
  source: ExportSource;
  /** Whether a query narrows the documents, for the description. */
  filtered: boolean;
  /** The JSON mode the tab shows, offered first. */
  jsonMode: EJsonMode;
  /**
   * The fields Choose fields offers, when the collection's sample would not
   * fit them: a pipeline's output, read from the page shown.
   */
  shownFields?: () => SchemaField[];
  onClose: () => void;
}

/** What each mode keeps, so a lossy choice is known before the export runs. */
const JSON_HINTS = {
  relaxed: 'export.relaxedHint',
  extended: 'export.extendedHint',
  canonical: 'export.canonicalHint',
} as const;

/** The fields offered, as sampled, and the rows as the user has changed them. */
type FieldChoice =
  | { step: 'closed' }
  | { step: 'loading' }
  | { step: 'failed'; message: string }
  | { step: 'open'; original: FieldRow[]; rows: FieldRow[] };

type ExportStatus =
  | { step: 'choosing'; cancelled?: boolean }
  | { step: 'running'; exportId: string; documents: number }
  | { step: 'done'; path: string; documents: number }
  | { step: 'failed'; message: string };

/**
 * Exports the documents a tab's query selects (all of them, not just the
 * page) to a file chosen in the system's Save dialog. Closing the dialog
 * while it runs cancels the export, and no file is left behind.
 */
export function ExportDialog({
  source,
  filtered,
  jsonMode,
  shownFields,
  onClose,
}: ExportDialogProps) {
  const [format, setFormat] = useState<ExportFormat>('json');
  const [mode, setMode] = useState<ExportJsonMode>(jsonMode);
  const [formulaProtection, setFormulaProtection] = useState(true);
  const [status, setStatus] = useState<ExportStatus>({ step: 'choosing' });
  const [choice, setChoice] = useState<FieldChoice>({ step: 'closed' });
  const runningId = status.step === 'running' ? status.exportId : null;
  // Errors cross IPC as messages only, so a cancel is known by having asked for it.
  const cancelling = useRef<string | null>(null);

  useEffect(() => {
    if (!runningId) return;
    return window.burrowly.export.onProgress(({ exportId, documents }) => {
      if (exportId !== runningId) return;
      setStatus((current) =>
        current.step === 'running' && current.exportId === exportId
          ? { ...current, documents }
          : current,
      );
    });
  }, [runningId]);

  const fields = choice.step === 'open' ? exportFields(choice.rows, choice.original) : undefined;
  const fieldProblem =
    choice.step === 'open' &&
    checkFieldPaths(choice.rows.map(({ target, included }) => (included ? target : null))).length >
      0;

  const chooseFields = async () => {
    if (shownFields) {
      const rows = fieldRows(shownFields());
      setChoice({ step: 'open', original: rows, rows });
      return;
    }
    setChoice({ step: 'loading' });
    try {
      const { connectionId, database, collection } = source;
      const schema = await window.burrowly.query.sampleSchema({
        requestId: crypto.randomUUID(),
        connectionId,
        database,
        collection,
      });
      const rows = fieldRows(schema.fields);
      setChoice({ step: 'open', original: rows, rows });
    } catch (error: unknown) {
      setChoice({ step: 'failed', message: errorMessage(error) });
    }
  };

  const changeRows = (change: (rows: FieldRow[]) => FieldRow[]) => {
    setChoice((current) =>
      current.step === 'open' ? { ...current, rows: change(current.rows) } : current,
    );
  };

  const changeRow = (source: string, change: Partial<FieldRow>) => {
    changeRows((rows) => rows.map((row) => (row.source === source ? { ...row, ...change } : row)));
  };

  const start = async () => {
    const exportId = crypto.randomUUID();
    setStatus({ step: 'running', exportId, documents: 0 });
    try {
      const result = await window.burrowly.export.start({
        exportId,
        ...source,
        format,
        jsonMode: mode,
        formulaProtection,
        ...(fields && { fields }),
      });
      setStatus(
        result.path === null
          ? { step: 'choosing' }
          : { step: 'done', path: result.path, documents: result.documents },
      );
    } catch (error: unknown) {
      setStatus(
        cancelling.current === exportId
          ? { step: 'choosing', cancelled: true }
          : { step: 'failed', message: errorMessage(error) },
      );
    }
  };

  const cancel = () => {
    if (!runningId) return;
    cancelling.current = runningId;
    void window.burrowly.export.cancel({ exportId: runningId });
  };

  const close = () => {
    cancel();
    onClose();
  };

  const running = status.step === 'running';
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={t('export.title')}
      description={t(
        source.pipeline
          ? 'export.descriptionPipeline'
          : filtered
            ? 'export.descriptionQuery'
            : 'export.descriptionAll',
        { namespace: `${source.database}.${source.collection}` },
      )}
      footer={
        status.step === 'done' ? (
          <Button onClick={onClose}>{t('export.close')}</Button>
        ) : running ? (
          <Button variant="secondary" onClick={cancel}>
            {t('export.cancel')}
          </Button>
        ) : (
          <>
            <Button disabled={fieldProblem} onClick={() => void start()}>
              {t('export.start')}
            </Button>
            <Button variant="secondary" onClick={onClose}>
              {t('export.close')}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-4">
        <RadioGroup
          legend={t('export.format')}
          value={format}
          onChange={setFormat}
          options={[
            { value: 'json', label: 'JSON', disabled: running },
            { value: 'csv', label: 'CSV', disabled: running },
            { value: 'bson', label: 'BSON', disabled: running },
          ]}
        />
        {format === 'json' ? (
          <RadioGroup
            legend={t('export.jsonMode')}
            value={mode}
            onChange={setMode}
            options={[
              { value: 'relaxed', label: t('export.relaxed'), disabled: running },
              { value: 'extended', label: t('export.extended'), disabled: running },
              { value: 'canonical', label: t('export.canonical'), disabled: running },
            ]}
          />
        ) : format === 'bson' ? null : (
          <Checkbox
            label={t('export.formulaProtection')}
            hint={t('export.formulaProtectionHint')}
            checked={formulaProtection}
            disabled={running}
            onChange={(event) => setFormulaProtection(event.target.checked)}
          />
        )}
        <p className="text-xs text-muted">
          {t(
            format === 'json'
              ? JSON_HINTS[mode]
              : format === 'csv'
                ? 'export.csvHint'
                : fields
                  ? 'export.bsonMappedHint'
                  : 'export.bsonHint',
          )}
        </p>
        {choice.step === 'closed' ? (
          <div>
            <Button variant="secondary" disabled={running} onClick={() => void chooseFields()}>
              {t('export.chooseFields')}
            </Button>
          </div>
        ) : choice.step === 'loading' ? (
          <p role="status" className="text-sm text-muted">
            {t('export.fieldsLoading')}
          </p>
        ) : choice.step === 'failed' ? (
          <p role="alert" className="text-sm text-danger">
            {t('export.fieldsFailed', { message: choice.message })}
          </p>
        ) : (
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium">{t('export.fields')}</legend>
            <p className="text-xs text-muted">{t('export.fieldsHint')}</p>
            <ul className="flex max-h-60 flex-col gap-1 overflow-y-auto">
              {choice.rows.map(({ source: path, target, included }, at) => (
                <li key={path} className="flex items-center gap-2">
                  <Checkbox
                    label={path}
                    className="min-w-0 flex-1 break-all"
                    checked={included}
                    disabled={running}
                    onChange={(event) => changeRow(path, { included: event.target.checked })}
                  />
                  <Input
                    aria-label={t('export.fieldName', { field: path })}
                    className="w-40"
                    value={target}
                    disabled={running || !included}
                    onChange={(event) => changeRow(path, { target: event.target.value })}
                  />
                  <Button
                    variant="secondary"
                    aria-label={t('export.fieldUp', { field: path })}
                    disabled={running || at === 0}
                    onClick={() => changeRows((rows) => moved(rows, at, -1))}
                  >
                    ↑
                  </Button>
                  <Button
                    variant="secondary"
                    aria-label={t('export.fieldDown', { field: path })}
                    disabled={running || at === choice.rows.length - 1}
                    onClick={() => changeRows((rows) => moved(rows, at, 1))}
                  >
                    ↓
                  </Button>
                </li>
              ))}
            </ul>
            {fieldProblem && (
              <p role="alert" className="text-sm text-danger">
                {t('export.fieldsClash')}
              </p>
            )}
          </fieldset>
        )}
        {status.step === 'choosing' && status.cancelled && (
          <p role="status" className="text-sm text-muted">
            {t('export.cancelled')}
          </p>
        )}
        {status.step === 'running' && (
          <p role="status" className="text-sm">
            {t('export.running', { count: formatCount(status.documents) })}
          </p>
        )}
        {status.step === 'done' && (
          <p role="status" className="text-sm break-all">
            {t('export.done', { count: formatCount(status.documents), path: status.path })}
          </p>
        )}
        {status.step === 'failed' && (
          <p role="alert" className="text-sm text-danger">
            {t('export.failed', { message: status.message })}
          </p>
        )}
      </div>
    </Dialog>
  );
}
