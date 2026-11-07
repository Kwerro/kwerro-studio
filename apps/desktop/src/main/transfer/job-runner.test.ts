// SPDX-License-Identifier: GPL-3.0-or-later

import type { JobInfo } from '@burrowly/shared';
import { JobInfoSchema, JobReportSchema } from '@burrowly/shared';
import { describe, expect, it, vi } from 'vitest';
import { makeLogger } from '../connections/test-helpers';
import { UserFacingError } from '../ipc/user-facing-error';
import { EMPTY_JOB_REPORT, JobRunner, type JobControl, type JobSpec } from './job-runner';

const spec: JobSpec = {
  kind: 'import',
  connectionId: '00000000-0000-4000-8000-000000000001',
  database: 'db',
  collection: 'c',
};

function runner(options: Partial<ConstructorParameters<typeof JobRunner>[0]> = {}) {
  const sent: JobInfo[] = [];
  const logger = makeLogger();
  const jobs = new JobRunner({ logger, send: (job) => sent.push(job), ...options });
  return { jobs, sent, logger };
}

/** A job that waits to be told how it ended. */
function held() {
  let finish!: (report?: typeof EMPTY_JOB_REPORT) => void;
  let fail!: (reason: unknown) => void;
  let control!: JobControl;
  const work = (job: JobControl) => {
    control = job;
    return new Promise<typeof EMPTY_JOB_REPORT>((resolve, reject) => {
      finish = (report = EMPTY_JOB_REPORT) => {
        resolve(report);
      };
      fail = reject;
    });
  };
  return {
    work,
    finish: (report?: typeof EMPTY_JOB_REPORT) => {
      finish(report);
    },
    fail: (reason: unknown) => {
      fail(reason);
    },
    control: () => control,
  };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

describe('JobRunner', () => {
  it('starts a job, says so, and reports how it ended', async () => {
    const { jobs, sent } = runner();
    const job = held();
    const { jobId, state } = jobs.start(spec, job.work);
    expect(state).toBe('running');
    expect(jobs.result(jobId).report).toBeNull();

    job.finish({ ...EMPTY_JOB_REPORT, written: 3 });
    await settled();
    expect(jobs.result(jobId)).toMatchObject({
      job: { state: 'succeeded' },
      report: { written: 3 },
    });
    expect(sent.map(({ state: sentState }) => sentState)).toEqual(['running', 'succeeded']);
  });

  it('sends only what the schemas allow', async () => {
    const { jobs, sent } = runner();
    const job = held();
    const { jobId } = jobs.start(spec, job.work);
    job.finish();
    await settled();
    for (const info of sent) expect(JobInfoSchema.safeParse(info).success).toBe(true);
    expect(JobReportSchema.safeParse(jobs.result(jobId).report).success).toBe(true);
  });

  it('marks a job failed by its report, keeping the counts', async () => {
    const { jobs } = runner();
    const job = held();
    const { jobId } = jobs.start(spec, job.work);
    job.finish({ ...EMPTY_JOB_REPORT, written: 2, errorCode: 'bad-length' });
    await settled();
    expect(jobs.result(jobId)).toMatchObject({
      job: { state: 'failed' },
      report: { written: 2, errorCode: 'bad-length' },
    });
  });

  it('passes on what a user-facing error says', async () => {
    const { jobs } = runner();
    const job = held();
    const { jobId } = jobs.start(spec, job.work);
    job.fail(new UserFacingError('READ_ONLY', 'This connection is read-only.'));
    await settled();
    expect(jobs.result(jobId).report).toMatchObject({
      errorCode: 'READ_ONLY',
      message: 'This connection is read-only.',
    });
  });

  it('keeps any other error out of the report and the log', async () => {
    const { jobs, logger } = runner();
    const job = held();
    const { jobId } = jobs.start(spec, job.work);
    job.fail(new Error('secret value from a document'));
    await settled();
    const { report } = jobs.result(jobId);
    expect(report).toMatchObject({ errorCode: 'INTERNAL', message: null });
    expect(JSON.stringify([report, vi.mocked(logger.info).mock.calls])).not.toContain('secret');
  });

  it('cancels through the signal, and the job ends as cancelled with its counts', async () => {
    const { jobs, sent } = runner();
    const job = held();
    const { jobId } = jobs.start(spec, job.work);
    expect(jobs.cancel(jobId)).toEqual({ cancelled: true });
    expect(job.control().signal.aborted).toBe(true);
    expect(jobs.list()[0]?.state).toBe('cancelling');
    expect(jobs.cancel(jobId)).toEqual({ cancelled: false });

    job.finish({ ...EMPTY_JOB_REPORT, written: 7 });
    await settled();
    expect(jobs.result(jobId)).toMatchObject({
      job: { state: 'cancelled' },
      report: { written: 7 },
    });
    expect(sent.at(-1)?.state).toBe('cancelled');
  });

  it('calls a job cancelled even if its work then fails', async () => {
    const { jobs } = runner();
    const job = held();
    const { jobId } = jobs.start(spec, job.work);
    jobs.cancel(jobId);
    job.fail(new Error('stopped'));
    await settled();
    expect(jobs.result(jobId).job.state).toBe('cancelled');
  });

  it('cannot cancel what has ended or never was', async () => {
    const { jobs } = runner();
    const job = held();
    const { jobId } = jobs.start(spec, job.work);
    job.finish();
    await settled();
    expect(jobs.cancel(jobId)).toEqual({ cancelled: false });
    expect(jobs.cancel('00000000-0000-4000-8000-000000000009')).toEqual({ cancelled: false });
  });

  it('cancels everything on quit', () => {
    const { jobs } = runner();
    const one = held();
    const two = held();
    jobs.start(spec, one.work);
    jobs.start(spec, two.work);
    jobs.cancelAll();
    expect(one.control().signal.aborted).toBe(true);
    expect(two.control().signal.aborted).toBe(true);
  });

  it('refuses a job past the limit, and has room once one ends', async () => {
    const { jobs } = runner({ maxRunning: 1 });
    const job = held();
    jobs.start(spec, job.work);
    expect(() => jobs.start(spec, held().work)).toThrow(UserFacingError);
    job.finish();
    await settled();
    expect(jobs.start(spec, held().work).state).toBe('running');
  });

  it('counts a job being cancelled as running, until it has stopped', () => {
    const { jobs } = runner({ maxRunning: 1 });
    const { jobId } = jobs.start(spec, held().work);
    jobs.cancel(jobId);
    expect(() => jobs.start(spec, held().work)).toThrow(UserFacingError);
  });

  it('sends progress a few times a second, and keeps the latest for list', () => {
    let now = 1_000;
    const { jobs, sent } = runner({ now: () => now });
    const job = held();
    jobs.start(spec, job.work);
    const before = sent.length;
    job.control().progress({ documents: 1, bytes: 10 });
    job.control().progress({ documents: 2, bytes: 20, totalBytes: 100 });
    expect(sent.length).toBe(before + 1);
    now += 250;
    job.control().progress({ documents: 3, bytes: 30 });
    expect(sent.length).toBe(before + 2);
    job.control().progress({ documents: 4, bytes: 40 });
    expect(jobs.list()[0]).toMatchObject({ documents: 4, bytes: 40, totalBytes: 100 });
  });

  it('forgets the oldest finished jobs, and never a running one', async () => {
    const { jobs } = runner({ keepFinished: 2, maxRunning: 10 });
    const running = jobs.start(spec, held().work);
    const ids: string[] = [];
    for (let n = 0; n < 4; n++) {
      const job = held();
      ids.push(jobs.start(spec, job.work).jobId);
      job.finish();
      await settled();
    }
    expect(jobs.list().map(({ jobId }) => jobId)).toEqual([running.jobId, ids[2], ids[3]]);
    expect(() => jobs.result(ids[0] ?? '')).toThrow(UserFacingError);
  });

  it('logs the kind and counts, and no names', async () => {
    const { jobs, logger } = runner();
    const job = held();
    jobs.start({ ...spec, database: 'secretdb', collection: 'secretcoll' }, job.work);
    job.finish();
    await settled();
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain('secret');
  });
});
