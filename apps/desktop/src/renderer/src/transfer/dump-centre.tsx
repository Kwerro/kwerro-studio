// SPDX-License-Identifier: GPL-3.0-or-later

import type { JobInfo } from '@burrowly/shared';
import { Button } from '@burrowly/ui';
import { t } from '../i18n';
import { DumpDialog } from './dump-dialog';
import { useDumpUi } from './dump-store';
import { isFinished, jobPercent } from './import-model';
import { RestoreDialog } from './restore-dialog';
import { useRestoreUi } from './restore-store';
import { useDumpJobs } from './use-dump-jobs';

function jobLabel(job: JobInfo): string {
  const name = job.collection ?? job.database ?? '';
  const restore = job.kind === 'restore';
  if (isFinished(job)) return t(restore ? 'restore.jobEnded' : 'dump.jobEnded', { name });
  const percent = jobPercent(job);
  return t(restore ? 'restore.jobRunning' : 'dump.jobRunning', {
    name,
    percent: percent === null ? '' : ` ${percent}%`,
  });
}

/**
 * The dumps and restores there are, at the foot of the sidebar, and the
 * dialog that sets one up or shows it.
 */
export function DumpCentre() {
  const { jobs, adopt, dismiss } = useDumpJobs();
  const { target, jobId, show, close } = useDumpUi();
  const restoreTarget = useRestoreUi((ui) => ui.target);
  const closeRestore = useRestoreUi((ui) => ui.close);
  const job = jobs.find((known) => known.jobId === jobId) ?? null;
  const started = (begun: JobInfo) => {
    adopt(begun);
    closeRestore();
    show(begun.jobId);
  };
  const closeAll = () => {
    closeRestore();
    close();
  };

  let dialog = null;
  if (restoreTarget) {
    dialog = (
      <RestoreDialog
        key="choices"
        target={restoreTarget}
        job={null}
        onStarted={started}
        onDismiss={dismiss}
        onClose={closeAll}
      />
    );
  } else if (job?.kind === 'restore') {
    dialog = (
      <RestoreDialog
        key={job.jobId}
        target={null}
        job={job}
        onStarted={started}
        onDismiss={dismiss}
        onClose={closeAll}
      />
    );
  } else if (target || jobId) {
    dialog = (
      <DumpDialog
        key={target ? 'choices' : jobId}
        target={target}
        job={job}
        onStarted={started}
        onDismiss={dismiss}
        onClose={closeAll}
      />
    );
  }

  return (
    <>
      {/* Says when a dump or restore ends, also while its dialog is closed. */}
      <div role="status" className="sr-only">
        {jobs.filter(isFinished).map((known) => (
          <p key={known.jobId}>{jobLabel(known)}</p>
        ))}
      </div>
      {jobs.length > 0 && (
        <ul aria-label={t('dump.jobs')} className="flex flex-col gap-1 border-t border-border p-2">
          {jobs.map((known) => (
            <li key={known.jobId}>
              <Button
                size="sm"
                variant="secondary"
                className="w-full justify-start truncate"
                onClick={() => {
                  closeRestore();
                  show(known.jobId);
                }}
              >
                {jobLabel(known)}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {dialog}
    </>
  );
}
