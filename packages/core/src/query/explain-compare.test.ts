// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { parseCanonical } from '../ejson/value';
import { compareExplains } from './explain-compare';
import { readExplain } from './explain-plan';

const int = (n: number) => ({ $numberInt: String(n) });
const read = (value: unknown) => readExplain(parseCanonical(JSON.stringify(value)));

/** A find before an index: it reads the whole collection. */
const scan = read({
  queryPlanner: { winningPlan: { stage: 'COLLSCAN' } },
  executionStats: {
    nReturned: int(10),
    executionTimeMillis: int(40),
    totalKeysExamined: int(0),
    totalDocsExamined: int(20_000),
    executionStages: { stage: 'COLLSCAN', nReturned: int(10), docsExamined: int(20_000) },
  },
});

/** The same find after it: it reads only what it returns. */
const indexed = read({
  queryPlanner: { winningPlan: { stage: 'FETCH', inputStage: { stage: 'IXSCAN' } } },
  executionStats: {
    nReturned: int(10),
    executionTimeMillis: int(0),
    totalKeysExamined: int(10),
    totalDocsExamined: int(10),
    executionStages: {
      stage: 'FETCH',
      nReturned: int(10),
      docsExamined: int(10),
      inputStage: { stage: 'IXSCAN', nReturned: int(10), keysExamined: int(10) },
    },
  },
});

describe('compareExplains', () => {
  it('gives each total before and after, with how much it changed', () => {
    const { totals } = compareExplains(scan, indexed);
    expect(totals).toEqual([
      { key: 'nReturned', before: 10, after: 10, ratio: 1 },
      { key: 'totalKeysExamined', before: 0, after: 10 },
      { key: 'totalDocsExamined', before: 20_000, after: 10, ratio: 10 / 20_000 },
      { key: 'executionTimeMillis', before: 40, after: 0, ratio: 0 },
    ]);
  });

  it('says which marks went away and which came', () => {
    expect(compareExplains(scan, indexed)).toMatchObject({
      gone: ['collectionScan', 'examinesMany'],
      added: [],
    });
    expect(compareExplains(indexed, scan)).toMatchObject({
      gone: [],
      added: ['collectionScan', 'examinesMany'],
    });
  });

  it('matches stages by place and name, and says when the shape changed', () => {
    const changed = compareExplains(scan, indexed);
    expect(changed.sameShape).toBe(false);
    expect(changed.stages).toEqual([]);
    const same = compareExplains(indexed, indexed);
    expect(same.sameShape).toBe(true);
    expect(same.stages.map(({ id, name }) => [id, name])).toEqual([
      ['0', 'FETCH'],
      ['0.0', 'IXSCAN'],
    ]);
  });

  it('leaves out a total either side lacks', () => {
    const planOnly = read({ queryPlanner: { winningPlan: { stage: 'COLLSCAN' } } });
    expect(compareExplains(planOnly, indexed).totals[0]).toEqual({ key: 'nReturned', after: 10 });
  });
});
