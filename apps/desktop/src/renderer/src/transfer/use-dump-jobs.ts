// SPDX-License-Identifier: GPL-3.0-or-later

import { useCallback, useEffect, useState } from 'react';
import type { JobInfo } from '@burrowly/shared';
import { markSeen, seenJobs } from './seen-jobs';

/** Dumps and restores belong to no tab: the sidebar keeps them. */
const SIDEBAR_KINDS: readonly JobInfo['kind'][] = ['dump', 'restore'];

const isOwn = (job: JobInfo) => SIDEBAR_KINDS.includes(job.kind) && !seenJobs().includes(job.jobId);

/**
 * Dumps and restores running, or whose report is still to be read. They
 * belong to no tab, and main keeps them through a reload, so the sidebar
 * asks for them.
 */
export function useDumpJobs() {
  const [jobs, setJobs] = useState<JobInfo[]>([]);

  const adopt = useCallback((job: JobInfo) => {
    setJobs((current) =>
      current.some(({ jobId }) => jobId === job.jobId) ? current : [...current, job],
    );
  }, []);

  useEffect(() => {
    let live = true;
    const stopListening = window.burrowly.jobs.onProgress((job) => {
      if (!isOwn(job)) return;
      setJobs((current) =>
        current.some(({ jobId }) => jobId === job.jobId)
          ? current.map((known) => (known.jobId === job.jobId ? job : known))
          : [...current, job],
      );
    });
    void window.burrowly.jobs
      .list({})
      .then(({ jobs: listed }) => {
        if (live) listed.filter(isOwn).forEach(adopt);
      })
      .catch(() => undefined);
    return () => {
      live = false;
      stopListening();
    };
  }, [adopt]);

  /** The user is done with this job: it is not offered again, even after a reload. */
  const dismiss = useCallback((jobId: string) => {
    markSeen(jobId);
    setJobs((current) => current.filter((job) => job.jobId !== jobId));
  }, []);

  return { jobs, adopt, dismiss };
}
