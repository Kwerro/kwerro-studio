// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import type {
  CancelResponse,
  JobInfo,
  JobKind,
  JobReport,
  JobResultResponse,
} from '@burrowly/shared';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';

/*
 * Long-running operations, independent of any window: a job goes on through
 * a reload, and the UI finds it again with `list`. Quitting cancels them.
 * What is kept holds names and counts, never paths or document values, and
 * logs hold less: the kind, the outcome and the counts.
 */

/** Jobs running at once; more are refused until one finishes. */
const DEFAULT_MAX_RUNNING = 4;
/** Finished jobs kept for a window that comes back; the oldest go first. */
const DEFAULT_KEEP_FINISHED = 20;
const PROGRESS_INTERVAL_MS = 250;

export const EMPTY_JOB_REPORT: JobReport = {
  written: 0,
  skipped: 0,
  failed: 0,
  failures: [],
  withoutId: 0,
  errorCode: null,
  message: null,
};

export interface JobSpec {
  kind: JobKind;
  connectionId: string;
  database: string | null;
  collection: string | null;
}

/** What a job's work sees of the job. */
export interface JobControl {
  jobId: string;
  signal: AbortSignal;
  /** Shown a few times a second at most. */
  progress(update: { documents: number; bytes: number; totalBytes?: number }): void;
}

export type JobWork = (job: JobControl) => Promise<JobReport>;

export interface JobRunnerOptions {
  logger: Logger;
  send: (job: JobInfo) => void;
  maxRunning?: number;
  keepFinished?: number;
  now?: () => number;
}

interface Job {
  info: JobInfo;
  abort: AbortController;
  report: JobReport | null;
  lastSent: number;
}

const isFinished = ({ state }: JobInfo) =>
  state === 'succeeded' || state === 'failed' || state === 'cancelled';

export class JobRunner {
  /** In the order they started. */
  private readonly jobs = new Map<string, Job>();
  private readonly now: () => number;

  constructor(private readonly options: JobRunnerOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Starts a job and returns at once; `work` goes on in the background. */
  start(spec: JobSpec, work: JobWork): JobInfo {
    const running = [...this.jobs.values()].filter(({ info }) => !isFinished(info));
    if (running.length >= (this.options.maxRunning ?? DEFAULT_MAX_RUNNING)) {
      throw new UserFacingError(
        'UNAVAILABLE',
        'Too many jobs are running. Wait for one to finish.',
      );
    }
    const job: Job = {
      info: {
        ...spec,
        jobId: randomUUID(),
        state: 'running',
        startedAt: this.now(),
        finishedAt: null,
        documents: 0,
        bytes: 0,
        totalBytes: null,
      },
      abort: new AbortController(),
      report: null,
      lastSent: 0,
    };
    this.jobs.set(job.info.jobId, job);
    this.options.logger.info('jobs.started', { kind: spec.kind });
    this.publish(job);
    void this.work(job, work);
    return { ...job.info };
  }

  /** How many jobs have not ended yet. */
  activeCount(): number {
    return [...this.jobs.values()].filter(
      ({ info }) => info.state === 'running' || info.state === 'cancelling',
    ).length;
  }

  list(): JobInfo[] {
    return [...this.jobs.values()].map(({ info }) => ({ ...info }));
  }

  result(jobId: string): JobResultResponse {
    const job = this.jobs.get(jobId);
    if (!job) throw new UserFacingError('NOT_FOUND', 'That job is no longer known.');
    return { job: { ...job.info }, report: job.report };
  }

  cancel(jobId: string): CancelResponse {
    const job = this.jobs.get(jobId);
    if (!job || job.info.state !== 'running') return { cancelled: false };
    job.info.state = 'cancelling';
    job.abort.abort();
    this.publish(job);
    return { cancelled: true };
  }

  cancelAll(): void {
    for (const jobId of this.jobs.keys()) this.cancel(jobId);
  }

  private async work(job: Job, work: JobWork): Promise<void> {
    let report: JobReport;
    try {
      report = await work({
        jobId: job.info.jobId,
        signal: job.abort.signal,
        progress: (update) => {
          this.progress(job, update);
        },
      });
    } catch (error: unknown) {
      report = {
        ...EMPTY_JOB_REPORT,
        errorCode: error instanceof UserFacingError ? error.code : 'INTERNAL',
        message: error instanceof UserFacingError ? error.message : null,
      };
    }
    this.finish(job, report);
  }

  private progress(
    job: Job,
    { documents, bytes, totalBytes }: { documents: number; bytes: number; totalBytes?: number },
  ): void {
    job.info.documents = documents;
    job.info.bytes = bytes;
    if (totalBytes !== undefined) job.info.totalBytes = totalBytes;
    const now = this.now();
    if (now - job.lastSent < PROGRESS_INTERVAL_MS) return;
    job.lastSent = now;
    this.publish(job);
  }

  private finish(job: Job, report: JobReport): void {
    job.report = report;
    job.info.finishedAt = this.now();
    // A job's own channel can stop it too, as `export:cancel` does.
    if (job.abort.signal.aborted || report.errorCode === 'CANCELLED') job.info.state = 'cancelled';
    else job.info.state = report.errorCode === null ? 'succeeded' : 'failed';
    const { written, skipped, failed, errorCode } = report;
    this.options.logger.info('jobs.finished', {
      kind: job.info.kind,
      state: job.info.state,
      written,
      skipped,
      failed,
      ...(errorCode !== null && { errorCode }),
    });
    this.publish(job);
    this.forgetOldest();
  }

  private forgetOldest(): void {
    const finished = [...this.jobs.values()].filter(({ info }) => isFinished(info));
    const extra = finished.length - (this.options.keepFinished ?? DEFAULT_KEEP_FINISHED);
    for (const { info } of finished.slice(0, Math.max(0, extra))) this.jobs.delete(info.jobId);
  }

  private publish(job: Job): void {
    this.options.send({ ...job.info });
  }
}
