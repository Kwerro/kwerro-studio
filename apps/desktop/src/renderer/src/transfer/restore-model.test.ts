// SPDX-License-Identifier: GPL-3.0-or-later

import type { JobInfo, JobReport, RestoredCollection } from '@burrowly/shared';
import { describe, expect, it } from 'vitest';
import { leftSomeAsTheyWere, restoreOutcomeKey } from './restore-model';

const job = (change: Partial<JobInfo> = {}): JobInfo => ({
  jobId: '00000000-0000-4000-8000-000000000001',
  kind: 'restore',
  connectionId: '00000000-0000-4000-8000-000000000002',
  database: 'shop',
  collection: null,
  state: 'succeeded',
  startedAt: 0,
  finishedAt: 1,
  documents: 10,
  bytes: 50,
  totalBytes: 200,
  ...change,
});

const collection = (change: Partial<RestoredCollection> = {}): RestoredCollection => ({
  name: 'people',
  state: 'restored',
  written: 10,
  skipped: 0,
  failed: 0,
  indexesFailed: 0,
  ...change,
});

const report = (change: Partial<JobReport> = {}): JobReport => ({
  written: 10,
  skipped: 0,
  failed: 0,
  failures: [],
  withoutId: 0,
  errorCode: null,
  message: null,
  collections: [collection(), collection({ name: 'kept', state: 'kept', written: 0 })],
  ...change,
});

describe('how a restore ended', () => {
  it('is done only when every collection the preview changed was restored', () => {
    expect(restoreOutcomeKey(job(), report())).toBe('restore.outcome.done');
    expect(restoreOutcomeKey(job(), report({ failed: 1 }))).toBe('restore.outcome.partly');
    // An index the server would not build leaves its collection unswapped, with no error code.
    const unswapped = report({ collections: [collection({ state: 'notSwapped' })] });
    expect(restoreOutcomeKey(job(), unswapped)).toBe('restore.outcome.partly');
  });

  it('says when it was stopped or failed, whatever the counts', () => {
    expect(restoreOutcomeKey(job({ state: 'cancelled' }), report())).toBe(
      'restore.outcome.cancelled',
    );
    expect(restoreOutcomeKey(job({ state: 'failed' }), report())).toBe('restore.outcome.failed');
  });

  it('says the target is as it was where a collection was not swapped in', () => {
    expect(leftSomeAsTheyWere(report())).toBe(false);
    expect(leftSomeAsTheyWere(report({ collections: undefined }))).toBe(false);
    expect(leftSomeAsTheyWere(report({ collections: [collection({ state: 'notSwapped' })] }))).toBe(
      true,
    );
  });
});
