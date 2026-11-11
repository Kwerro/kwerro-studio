// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  ConnectionExportResponse,
  ConnectionFileFormat,
  ConnectionImportResponse,
} from '@burrowly/shared';
import { Button, Checkbox, Dialog, RadioGroup } from '@burrowly/ui';
import { useCommand } from '../commands/registry';
import { errorMessage } from '../error-message';
import { t } from '../i18n';
import {
  importConnections,
  openConnectionExport,
  useConnectionFilesUi,
} from './connection-files-state';
import { connectionsQueryKey, useConnectionList } from './queries';

/** The dialogs of connection files, and the Import/Export commands. */
export function ConnectionFilesHost() {
  const queryClient = useQueryClient();
  const runImport = () =>
    void importConnections(
      () => void queryClient.invalidateQueries({ queryKey: connectionsQueryKey }),
    );
  useCommand('connection.import', runImport);
  useCommand('connection.export', openConnectionExport);
  const exportOpen = useConnectionFilesUi((ui) => ui.exportOpen);
  const report = useConnectionFilesUi((ui) => ui.report);
  return (
    <>
      {exportOpen && (
        <ExportDialog onClose={() => useConnectionFilesUi.setState({ exportOpen: false })} />
      )}
      {report && (
        <ImportReport
          report={report}
          onClose={() => useConnectionFilesUi.setState({ report: null })}
        />
      )}
    </>
  );
}

const formats: ConnectionFileFormat[] = ['burrowly', 'compass', 'uris'];

function ExportDialog({ onClose }: { onClose: () => void }) {
  const { data } = useConnectionList();
  const connections = data?.connections ?? [];
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(() => new Set());
  const [format, setFormat] = useState<ConnectionFileFormat>('burrowly');
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const ids = connections.map(({ profile }) => profile.id).filter((id) => !unticked.has(id));
  const run = useMutation({
    mutationFn: () => window.burrowly.connections.exportFile({ ids, format, includeSecrets }),
  });
  const done: ConnectionExportResponse | undefined =
    run.data && run.data.path !== null ? run.data : undefined;
  const toggle = (id: string, ticked: boolean) =>
    setUnticked((current) => {
      const next = new Set(current);
      if (ticked) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('connectionFiles.export.title')}
      description={t('connectionFiles.export.description')}
      footer={
        done ? (
          <Button onClick={onClose}>{t('connectionFiles.close')}</Button>
        ) : (
          <>
            <Button disabled={ids.length === 0 || run.isPending} onClick={() => run.mutate()}>
              {t('connectionFiles.export.run', { count: String(ids.length) })}
            </Button>
            <Button variant="secondary" onClick={onClose}>
              {t('connectionFiles.cancel')}
            </Button>
          </>
        )
      }
    >
      {done ? (
        <div role="status" className="flex flex-col gap-2 text-sm">
          <p>
            {t('connectionFiles.export.done', { count: String(done.count), path: done.path ?? '' })}
          </p>
          {done.lossy > 0 && (
            <p className="text-warning">
              {t('connectionFiles.export.lossy', { count: String(done.lossy) })}
            </p>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 text-sm font-medium">
              {t('connectionFiles.export.which')}
            </legend>
            <div className="flex max-h-56 flex-col gap-1 overflow-auto rounded-md border border-border p-2">
              {connections.map(({ profile }) => (
                <Checkbox
                  key={profile.id}
                  label={profile.folder ? `${profile.folder} / ${profile.name}` : profile.name}
                  checked={!unticked.has(profile.id)}
                  onChange={(event) => toggle(profile.id, event.target.checked)}
                />
              ))}
            </div>
          </fieldset>
          <RadioGroup
            legend={t('connectionFiles.export.format')}
            value={format}
            options={formats.map((value) => ({
              value,
              label: t(`connectionFiles.format.${value}`),
            }))}
            onChange={setFormat}
          />
          <p className="-mt-2 text-xs text-muted">{t(`connectionFiles.formatHint.${format}`)}</p>
          <Checkbox
            label={t('connectionFiles.export.secrets')}
            hint={t('connectionFiles.export.secretsHint')}
            checked={includeSecrets}
            onChange={(event) => setIncludeSecrets(event.target.checked)}
          />
          {includeSecrets && (
            <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
              {t('connectionFiles.export.secretsWarning')}
            </p>
          )}
          {run.isError && (
            <p role="alert" className="text-sm text-danger">
              {t('connectionFiles.export.failed', { message: errorMessage(run.error) })}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}

function ImportReport({
  report,
  onClose,
}: {
  report: ConnectionImportResponse | { error: string };
  onClose: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('connectionFiles.import.title')}
      footer={<Button onClick={onClose}>{t('connectionFiles.close')}</Button>}
    >
      {'error' in report ? (
        <p role="alert" className="text-sm text-danger">
          {t('connectionFiles.import.failed', { message: report.error })}
        </p>
      ) : (
        <div role="status" className="flex flex-col gap-2 text-sm">
          <p>
            {report.format === null
              ? t('connectionFiles.import.unknown')
              : t('connectionFiles.import.done', {
                  count: String(report.imported),
                  format: t(`connectionFiles.format.${report.format}`),
                })}
          </p>
          {report.renamed > 0 && (
            <p>{t('connectionFiles.import.renamed', { count: String(report.renamed) })}</p>
          )}
          {report.withoutSecrets > 0 && (
            <p className="text-warning">
              {t('connectionFiles.import.withoutSecrets', { count: String(report.withoutSecrets) })}
            </p>
          )}
          {report.skipped.length > 0 && report.format !== null && (
            <>
              <p className="text-warning">
                {t('connectionFiles.import.skipped', { count: String(report.skipped.length) })}
              </p>
              <ul className="max-h-40 list-disc overflow-auto pl-5 text-xs text-muted">
                {report.skipped.map((skip, index) => (
                  <li key={index}>
                    {skip.entry}: {t(`connectionFiles.problem.${skip.problem}`)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}
