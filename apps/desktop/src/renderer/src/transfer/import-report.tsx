// SPDX-License-Identifier: GPL-3.0-or-later

import type { DataPosition, JobInfo, JobReport } from '@burrowly/shared';
import { formatBytes, formatCount } from '../format';
import { t, type MessageKey } from '../i18n';
import { faultWords, jobPercent, outcomeKey } from './import-model';

type Fault = DataPosition & { code: string };

const RUNNING: Partial<Record<JobInfo['kind'], MessageKey>> & Record<'import', MessageKey> = {
  import: 'import.running',
  check: 'import.checking',
  dump: 'dump.running',
};

function place({ document, line }: Fault): string {
  return line === undefined
    ? t('import.fault.document', { document: formatCount(document) })
    : t('import.fault.line', { document: formatCount(document), line: formatCount(line) });
}

/** Faults by their place in the file. Only positions and codes: never what the file holds. */
export function FaultList({ faults }: { faults: readonly Fault[] }) {
  if (faults.length === 0) return null;
  return (
    <ul aria-label={t('import.faults')} className="flex flex-col gap-0.5 text-xs">
      {faults.map((fault, at) => {
        const words = faultWords(fault.code);
        return (
          <li key={at}>
            {place(fault)}: {words ? t(words) : fault.code}
          </li>
        );
      })}
    </ul>
  );
}

/** A running job: what it has done, and how far through the file it is. */
export function JobProgress({ job }: { job: JobInfo }) {
  const percent = jobPercent(job);
  const count = formatCount(job.documents);
  return (
    <div className="flex flex-col gap-2">
      <progress
        aria-label={t('import.progress')}
        className="w-full accent-primary"
        max={100}
        {...(percent !== null && { value: percent })}
      />
      <p role="status" className="text-sm">
        {job.state === 'cancelling'
          ? t('import.stopping')
          : t(RUNNING[job.kind] ?? RUNNING.import, {
              count,
              read: formatBytes(job.bytes),
              total: formatBytes(job.totalBytes ?? 0),
            })}
      </p>
    </div>
  );
}

/** How a job ended, and what stays in the collection. */
export function JobResult({ job, report }: { job: JobInfo; report: JobReport }) {
  const { written, skipped, failed, withoutId, failures, errorCode, message } = report;
  const unfinished = job.kind === 'import' && job.state !== 'succeeded';
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p role={job.state === 'failed' ? 'alert' : 'status'}>
        {t(outcomeKey(job, report), {
          count: formatCount(job.documents),
          failed: formatCount(failed),
        })}
      </p>
      {job.kind === 'import' && (
        <dl className="grid w-fit grid-cols-[auto_auto] gap-x-4 gap-y-0.5">
          <dt className="text-muted">{t('import.written')}</dt>
          <dd data-testid="import-written">{formatCount(written)}</dd>
          <dt className="text-muted">{t('import.skipped')}</dt>
          <dd data-testid="import-skipped">{formatCount(skipped)}</dd>
          <dt className="text-muted">{t('import.failed')}</dt>
          <dd data-testid="import-failed">{formatCount(failed)}</dd>
        </dl>
      )}
      {job.state === 'failed' && (
        <p className="text-danger">
          {message ?? t('import.failedCode', { code: errorCode ?? 'INTERNAL' })}
        </p>
      )}
      {unfinished && <p>{t('import.staysWritten')}</p>}
      {unfinished && withoutId > 0 && (
        <p className="text-warning">
          {t('import.repeatWarning', { count: formatCount(withoutId) })}
        </p>
      )}
      <FaultList faults={failures} />
      {failed > failures.length && (
        <p className="text-xs text-muted">
          {t('import.moreFaults', { count: formatCount(failed - failures.length) })}
        </p>
      )}
      {job.kind === 'check' && <p className="text-xs text-muted">{t('import.checkHint')}</p>}
    </div>
  );
}
