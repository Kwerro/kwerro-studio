// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect, useState } from 'react';
import type { JobInfo, JobReport } from '@burrowly/shared';
import { isFinished } from './import-model';

export interface ImportJobTarget {
  connectionId: string;
  database: string;
  collection: string;
}

const SEEN_KEY = 'burrowly.seenImportJobs';
const SEEN_KEPT = 100;

/** Jobs end with the app, so what was seen need only outlast a reload of the window. */
function seenJobs(): string[] {
  try {
    const seen: unknown = JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? '[]');
    return Array.isArray(seen) ? seen.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function markSeen(jobId: string): void {
  try {
    sessionStorage.setItem(SEEN_KEY, JSON.stringify([...seenJobs(), jobId].slice(-SEEN_KEPT)));
  } catch {
    // A job seen again after a reload does no harm.
  }
}

/**
 * The import of a collection that is running, or whose report is still to be
 * read. It outlives the dialog and the window: main keeps the job, so a tab
 * finds it again by asking, and goes on from there.
 */
export function useImportJob({ connectionId, database, collection }: ImportJobTarget) {
  const [job, setJob] = useState<JobInfo | null>(null);
  const [report, setReport] = useState<JobReport | null>(null);

  useEffect(() => {
    let live = true;
    const belongs = (info: JobInfo) =>
      (info.kind === 'import' || info.kind === 'check') &&
      info.connectionId === connectionId &&
      info.database === database &&
      info.collection === collection &&
      !seenJobs().includes(info.jobId);
    const stopListening = window.burrowly.jobs.onProgress((info) => {
      if (!belongs(info)) return;
      setJob((current) =>
        !current || current.jobId === info.jobId || isFinished(current) ? info : current,
      );
    });
    void window.burrowly.jobs
      .list({})
      .then(({ jobs }) => {
        const found = jobs.findLast(belongs);
        if (live && found) setJob((current) => current ?? found);
      })
      .catch(() => undefined);
    return () => {
      live = false;
      stopListening();
      setJob(null);
      setReport(null);
    };
  }, [connectionId, database, collection]);

  const finishedId = job && isFinished(job) ? job.jobId : null;
  useEffect(() => {
    if (!finishedId) return;
    let live = true;
    void window.burrowly.jobs
      .result({ jobId: finishedId })
      .then((result) => {
        if (live) setReport(result.report);
      })
      // Main keeps only the latest reports: one it has forgotten cannot be shown.
      .catch(() => {
        if (live) setJob(null);
      });
    return () => {
      live = false;
    };
  }, [finishedId]);

  /** The job a run returned. Its events may have got here first, and they are newer. */
  const adopt = useCallback((started: JobInfo) => {
    setReport(null);
    setJob((current) => (current?.jobId === started.jobId ? current : started));
  }, []);

  /** The user is done with this job: it is not offered again, even after a reload. */
  const dismiss = useCallback((jobId: string) => {
    markSeen(jobId);
    setReport(null);
    setJob((current) => (current?.jobId === jobId ? null : current));
  }, []);

  return { job, report, adopt, dismiss };
}
