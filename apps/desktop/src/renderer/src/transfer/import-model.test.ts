// SPDX-License-Identifier: GPL-3.0-or-later

import type { JobInfo, JobReport } from '@burrowly/shared';
import { describe, expect, it } from 'vitest';
import {
  clashingRows,
  columnRows,
  faultWords,
  importColumns,
  isFinished,
  jobPercent,
  lacksId,
  outcomeKey,
  pathRows,
} from './import-model';

const job = (change: Partial<JobInfo> = {}): JobInfo => ({
  jobId: '00000000-0000-4000-8000-000000000001',
  kind: 'import',
  connectionId: '00000000-0000-4000-8000-000000000002',
  database: 'db',
  collection: 'c',
  state: 'succeeded',
  startedAt: 0,
  finishedAt: 1,
  documents: 10,
  bytes: 50,
  totalBytes: 200,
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
  ...change,
});

describe('column rows', () => {
  const csv = {
    delimiter: ',' as const,
    columns: [
      { name: 'id', type: 'int32' as const },
      { name: 'name', type: 'string' as const },
    ],
  };

  it('starts with every column, under its own name and suggested type', () => {
    expect(columnRows(csv)).toEqual([
      { column: 0, name: 'id', target: 'id', type: 'int32', included: true },
      { column: 1, name: 'name', target: 'name', type: 'string', included: true },
    ]);
  });

  it('sends what the user chose, and keeps each column’s place in the file', () => {
    const [first, second] = columnRows(csv);
    if (!first || !second) throw new Error('no rows');
    expect(
      importColumns([
        { ...first, included: false },
        { ...second, target: 'who.name', type: 'json' },
      ]),
    ).toEqual([{ column: 1, target: 'who.name', type: 'json' }]);
  });
});

describe('path rows', () => {
  it('offers the deepest paths only, as a field and one inside it cannot both move', () => {
    expect(pathRows(['a', 'a.b', 'c', 'ab']).map(({ source }) => source)).toEqual([
      'a.b',
      'c',
      'ab',
    ]);
  });
});

describe('clashing rows', () => {
  const row = (target: string, included = true) => ({ target, included });

  it('finds names that cannot be fields of one document, by their place', () => {
    expect(clashingRows([row('a'), row('a')])).toEqual(new Set([1]));
    expect(clashingRows([row('a'), row('a.b')])).toEqual(new Set([1]));
    expect(clashingRows([row('a'), row('')])).toEqual(new Set([1]));
    expect(clashingRows([row('a..b')])).toEqual(new Set([0]));
  });

  it('ignores a column that is skipped', () => {
    expect(clashingRows([row('a'), row('a', false), row('', false)])).toEqual(new Set());
  });
});

describe('lacksId', () => {
  const row = (target: string, included = true) => ({ target, included });

  it('warns only when nothing becomes the _id', () => {
    expect(lacksId([row('a')])).toBe(true);
    expect(lacksId([row('_id', false), row('a')])).toBe(true);
    expect(lacksId([row('_idea')])).toBe(true);
    expect(lacksId([row('_id')])).toBe(false);
    expect(lacksId([row('_id.part')])).toBe(false);
  });

  it('says nothing about a file whose fields are not known', () => {
    expect(lacksId([])).toBe(false);
  });
});

describe('jobs', () => {
  it('knows a running job from a finished one', () => {
    expect(isFinished(job({ state: 'running' }))).toBe(false);
    expect(isFinished(job({ state: 'cancelling' }))).toBe(false);
    expect(isFinished(job({ state: 'failed' }))).toBe(true);
  });

  it('shows how far a job has read, once its size is known', () => {
    expect(jobPercent(job())).toBe(25);
    expect(jobPercent(job({ bytes: 199 }))).toBe(99);
    expect(jobPercent(job({ bytes: 300 }))).toBe(100);
    expect(jobPercent(job({ totalBytes: null }))).toBeNull();
    expect(jobPercent(job({ totalBytes: 0 }))).toBeNull();
  });

  it('never calls an import done when documents failed or it stopped', () => {
    expect(outcomeKey(job(), report())).toBe('import.outcome.done');
    expect(outcomeKey(job(), report({ failed: 1 }))).toBe('import.outcome.partly');
    expect(outcomeKey(job({ state: 'failed' }), report())).toBe('import.outcome.failed');
    expect(outcomeKey(job({ state: 'cancelled' }), report())).toBe('import.outcome.cancelled');
  });

  it('tells a check from an import', () => {
    const check = { kind: 'check' as const };
    expect(outcomeKey(job(check), report())).toBe('import.outcome.checkClean');
    expect(outcomeKey(job(check), report({ failed: 2 }))).toBe('import.outcome.checkFaults');
    expect(outcomeKey(job({ ...check, state: 'cancelled' }), report())).toBe(
      'import.outcome.checkCancelled',
    );
  });

  it('has words for the common faults and shows other codes as they are', () => {
    expect(faultWords('duplicateKey')).toBe('import.fault.duplicateKey');
    expect(faultWords('server-11000')).toBeUndefined();
  });
});
