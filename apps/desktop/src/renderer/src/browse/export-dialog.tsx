// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState } from 'react';
import type { EJsonMode } from '@burrowly/core';
import type { ExportFormat, ExportJsonMode, ExportRequest } from '@burrowly/shared';
import { Button, Checkbox, Dialog, RadioGroup } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { formatCount } from '../format';
import { t } from '../i18n';

/** What to export: a collection of the tab's database and the query shown. */
export type ExportSource = Pick<
  ExportRequest,
  'connectionId' | 'database' | 'collection' | 'query' | 'sort'
>;

export interface ExportDialogProps {
  source: ExportSource;
  /** Whether a query narrows the documents, for the description. */
  filtered: boolean;
  /** The JSON mode the tab shows, offered first. */
  jsonMode: EJsonMode;
  onClose: () => void;
}

/** What each mode keeps, so a lossy choice is known before the export runs. */
const JSON_HINTS = {
  relaxed: 'export.relaxedHint',
  extended: 'export.extendedHint',
  canonical: 'export.canonicalHint',
} as const;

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
export function ExportDialog({ source, filtered, jsonMode, onClose }: ExportDialogProps) {
  const [format, setFormat] = useState<ExportFormat>('json');
  const [mode, setMode] = useState<ExportJsonMode>(jsonMode);
  const [formulaProtection, setFormulaProtection] = useState(true);
  const [status, setStatus] = useState<ExportStatus>({ step: 'choosing' });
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
      description={t(filtered ? 'export.descriptionQuery' : 'export.descriptionAll', {
        namespace: `${source.database}.${source.collection}`,
      })}
      footer={
        status.step === 'done' ? (
          <Button onClick={onClose}>{t('export.close')}</Button>
        ) : running ? (
          <Button variant="secondary" onClick={cancel}>
            {t('export.cancel')}
          </Button>
        ) : (
          <>
            <Button onClick={() => void start()}>{t('export.start')}</Button>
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
        ) : (
          <Checkbox
            label={t('export.formulaProtection')}
            hint={t('export.formulaProtectionHint')}
            checked={formulaProtection}
            disabled={running}
            onChange={(event) => setFormulaProtection(event.target.checked)}
          />
        )}
        <p className="text-xs text-muted">
          {t(format === 'json' ? JSON_HINTS[mode] : 'export.csvHint')}
        </p>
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
