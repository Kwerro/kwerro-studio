// SPDX-License-Identifier: GPL-3.0-or-later

import type { JobInfo } from '@burrowly/shared';
import { Button } from '@burrowly/ui';
import { t } from '../i18n';
import { DumpDialog } from './dump-dialog';
import { useDumpUi } from './dump-store';
import { isFinished, jobPercent } from './import-model';
import { useDumpJobs } from './use-dump-jobs';

function jobLabel(job: JobInfo): string {
  const name = job.collection ?? job.database ?? '';
  if (isFinished(job)) return t('dump.jobEnded', { name });
  const percent = jobPercent(job);
  return t('dump.jobRunning', { name, percent: percent === null ? '' : ` ${percent}%` });
}

/** The dumps there are, at the foot of the sidebar, and the dialog that sets one up or shows it. */
export function DumpCentre() {
  const { jobs, adopt, dismiss } = useDumpJobs();
  const { target, jobId, show, close } = useDumpUi();
  const job = jobs.find((known) => known.jobId === jobId) ?? null;
  return (
    <>
      {jobs.length > 0 && (
        <ul aria-label={t('dump.jobs')} className="flex flex-col gap-1 border-t border-border p-2">
          {jobs.map((known) => (
            <li key={known.jobId}>
              <Button
                size="sm"
                variant="secondary"
                className="w-full justify-start truncate"
                onClick={() => show(known.jobId)}
              >
                {jobLabel(known)}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {(target || jobId) && (
        <DumpDialog
          key={target ? 'choices' : jobId}
          target={target}
          job={job}
          onStarted={(started) => {
            adopt(started);
            show(started.jobId);
          }}
          onDismiss={dismiss}
          onClose={close}
        />
      )}
    </>
  );
}
