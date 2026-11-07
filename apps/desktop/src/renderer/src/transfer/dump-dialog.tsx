// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useState } from 'react';
import type { DumpForm, JobInfo, JobReport } from '@burrowly/shared';
import { Button, Checkbox, Dialog, RadioGroup } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { formatCount } from '../format';
import { t } from '../i18n';
import type { DumpTarget } from './dump-store';
import { isFinished } from './import-model';
import { JobProgress } from './import-report';

export interface DumpDialogProps {
  /** Null when the dialog was opened on a job, with no choices to make. */
  target: DumpTarget | null;
  job: JobInfo | null;
  onStarted: (job: JobInfo) => void;
  onDismiss: (jobId: string) => void;
  onClose: () => void;
}

/** How a dump ended. The files are whole at their path, or there are none. */
function DumpResult({
  job,
  report,
  path,
}: {
  job: JobInfo;
  report: JobReport;
  path: string | null;
}) {
  if (job.state === 'cancelled') {
    return (
      <p role="status" className="text-sm">
        {t('dump.stopped')}
      </p>
    );
  }
  if (job.state === 'failed') {
    const message =
      report.message ?? t('dump.failedCode', { code: report.errorCode ?? 'INTERNAL' });
    return (
      <p role="alert" className="text-sm text-danger">
        {t('dump.failed', { message })}
      </p>
    );
  }
  const count = formatCount(report.written);
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p role="status" className="break-all">
        {path ? t('dump.doneAt', { count, path }) : t('dump.done', { count })}
      </p>
      {report.message && <p className="text-xs text-muted">{report.message}</p>}
    </div>
  );
}

/**
 * Sets up a dump, then follows it. A dump does not depend on this dialog:
 * closing it leaves the job going, and the sidebar brings it back.
 */
export function DumpDialog({ target, job, onStarted, onDismiss, onClose }: DumpDialogProps) {
  const [form, setForm] = useState<DumpForm>('archive');
  const [gzip, setGzip] = useState(true);
  const [starting, setStarting] = useState(false);
  const [path, setPath] = useState<string | null>(null);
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

  const start = async () => {
    if (!target) return;
    setStarting(true);
    setProblem(null);
    try {
      const started = await window.burrowly.dump.start({ ...target, form, gzip });
      setPath(started.path);
      if (started.job) onStarted(started.job);
    } catch (error: unknown) {
      setProblem(errorMessage(error));
    }
    setStarting(false);
  };

  const stop = () => {
    if (job) void window.burrowly.jobs.cancel({ jobId: job.jobId }).catch(() => undefined);
  };

  const close = () => {
    if (job && isFinished(job)) onDismiss(job.jobId);
    onClose();
  };

  const description = target
    ? target.collection === null
      ? t('dump.descriptionDatabase', { database: target.database })
      : t('dump.descriptionCollection', {
          namespace: `${target.database}.${target.collection}`,
        })
    : undefined;

  const footer = !job ? (
    <>
      <Button disabled={starting} onClick={() => void start()}>
        {t('dump.start')}
      </Button>
      <Button variant="secondary" onClick={close}>
        {t('dump.close')}
      </Button>
    </>
  ) : isFinished(job) ? (
    <Button onClick={close}>{t('dump.close')}</Button>
  ) : (
    <>
      <Button variant="secondary" disabled={job.state === 'cancelling'} onClick={stop}>
        {t('dump.stop')}
      </Button>
      <Button variant="secondary" onClick={onClose}>
        {t('dump.hide')}
      </Button>
    </>
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={t('dump.title')}
      {...(description !== undefined && { description })}
      footer={footer}
    >
      <div className="flex flex-col gap-4">
        {!job ? (
          <>
            <RadioGroup
              legend={t('dump.form')}
              value={form}
              onChange={setForm}
              options={[
                { value: 'archive', label: t('dump.archive'), disabled: starting },
                { value: 'directory', label: t('dump.directory'), disabled: starting },
              ]}
            />
            <p className="text-xs text-muted">
              {t(form === 'archive' ? 'dump.archiveHint' : 'dump.directoryHint')}
            </p>
            <Checkbox
              label={t('dump.gzip')}
              checked={gzip}
              disabled={starting}
              onChange={(event) => setGzip(event.target.checked)}
            />
            <p className="text-xs text-muted">{t('dump.snapshotHint')}</p>
          </>
        ) : !isFinished(job) ? (
          <JobProgress job={job} />
        ) : report ? (
          <DumpResult job={job} report={report} path={path} />
        ) : (
          !problem && (
            <p role="status" className="text-sm text-muted">
              {t('dump.loadingReport')}
            </p>
          )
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
