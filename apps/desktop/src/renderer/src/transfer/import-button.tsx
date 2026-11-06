// SPDX-License-Identifier: GPL-3.0-or-later

import type { JobInfo } from '@burrowly/shared';
import { Button } from '@burrowly/ui';
import { t, type MessageKey } from '../i18n';
import { isFinished, jobPercent } from './import-model';

function jobLabel(job: JobInfo): string {
  const check = job.kind === 'check';
  if (isFinished(job)) return t(check ? 'import.reopenChecked' : 'import.reopenDone');
  const percent = jobPercent(job);
  return t(check ? 'import.reopenChecking' : 'import.reopenRunning', {
    percent: percent === null ? '' : ` ${percent}%`,
  });
}

/** Opens the import dialog, or, while there is a job to come back to, says how it is going. */
export function ImportButton({
  job,
  off,
  onOpen,
}: {
  job: JobInfo | null;
  /** Why this tab cannot import; null when it can. */
  off: MessageKey | null;
  onOpen: () => void;
}) {
  const refused = !job && off !== null;
  return (
    <Button
      size="sm"
      variant="secondary"
      disabled={refused}
      {...(refused && { title: t(off) })}
      onClick={onOpen}
    >
      {job ? jobLabel(job) : t('import.open')}
    </Button>
  );
}
