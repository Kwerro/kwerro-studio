// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { parseCanonical } from '../ejson/value';
import { explainSummary } from './explain';

const int = (n: number) => ({ $numberInt: String(n) });
const explain = (value: unknown) => explainSummary(parseCanonical(JSON.stringify(value)));

describe('explainSummary', () => {
  it('reads a classic plan with execution statistics, stage by stage', () => {
    const summary = explain({
      explainVersion: '1',
      queryPlanner: {
        namespace: 'shop.orders',
        winningPlan: {
          stage: 'FETCH',
          inputStage: { stage: 'IXSCAN', indexName: 'n_1', keyPattern: { n: int(1) } },
        },
        rejectedPlans: [{ stage: 'COLLSCAN', direction: 'forward' }],
      },
      executionStats: {
        nReturned: int(3),
        executionTimeMillis: int(2),
        totalKeysExamined: int(3),
        totalDocsExamined: int(3),
        executionStages: {
          stage: 'FETCH',
          nReturned: int(3),
          docsExamined: int(3),
          executionTimeMillisEstimate: int(0),
          inputStage: {
            stage: 'IXSCAN',
            nReturned: int(3),
            keysExamined: int(3),
            indexName: 'n_1',
            keyPattern: { n: int(1) },
            direction: 'forward',
          },
        },
      },
    });
    expect(summary).toMatchObject({
      namespace: 'shop.orders',
      totals: { nReturned: 3, executionTimeMillis: 2, totalKeysExamined: 3, totalDocsExamined: 3 },
      collectionScan: false,
      winningPlan: {
        stage: 'FETCH',
        nReturned: 3,
        docsExamined: 3,
        children: [
          {
            stage: 'IXSCAN',
            keysExamined: 3,
            details: [
              { label: 'index', value: 'n_1' },
              { label: 'keys', value: '{ n: 1 }' },
              { label: 'direction', value: 'forward' },
            ],
          },
        ],
      },
      rejectedPlans: [{ stage: 'COLLSCAN', collectionScan: true }],
      pipeline: [],
    });
    expect(summary.engine).toBeUndefined();
  });

  it('flags a plan that reads every document', () => {
    const summary = explain({
      queryPlanner: {
        winningPlan: { stage: 'SORT', inputStage: { stage: 'COLLSCAN', direction: 'forward' } },
        rejectedPlans: [],
      },
    });
    expect(summary.collectionScan).toBe(true);
    expect(summary.winningPlan?.children[0]).toMatchObject({
      stage: 'COLLSCAN',
      collectionScan: true,
    });
    expect(summary.totals).toEqual({});
  });

  it('reads the slot-based engine’s plan from queryPlan', () => {
    const summary = explain({
      explainVersion: '2',
      queryPlanner: {
        winningPlan: {
          queryPlan: { stage: 'GROUP', inputStage: { stage: 'COLLSCAN' } },
          slotBasedPlan: { slots: '…', stages: '…' },
        },
        rejectedPlans: [],
      },
      executionStats: { nReturned: int(2), executionStages: { stage: 'mkbson' } },
    });
    expect(summary).toMatchObject({
      engine: 'sbe',
      winningPlan: { stage: 'GROUP', children: [{ stage: 'COLLSCAN' }] },
      totals: { nReturned: 2 },
    });
  });

  it('reads a pipeline: its $cursor’s plan, then the stages after it', () => {
    const summary = explain({
      stages: [
        {
          $cursor: {
            queryPlanner: {
              winningPlan: { stage: 'PROJECTION_SIMPLE', inputStage: { stage: 'COLLSCAN' } },
            },
            executionStats: { nReturned: int(120), executionTimeMillis: int(4) },
          },
          nReturned: int(120),
        },
        { $group: { _id: '$city' }, nReturned: int(2), executionTimeMillisEstimate: int(1) },
        { $sort: { sortKey: { _id: int(1) } }, nReturned: int(2) },
      ],
    });
    expect(summary).toMatchObject({
      winningPlan: { stage: 'PROJECTION_SIMPLE' },
      totals: { nReturned: 120, executionTimeMillis: 4 },
      pipeline: [
        { stage: '$group', nReturned: 2, executionTimeMillisEstimate: 1 },
        { stage: '$sort', nReturned: 2 },
      ],
      collectionScan: true,
    });
  });

  it('reads each shard’s plan under the merge', () => {
    const summary = explain({
      queryPlanner: {
        winningPlan: {
          stage: 'SHARD_MERGE',
          shards: [
            { shardName: 'rs0', winningPlan: { stage: 'IXSCAN', indexName: '_id_' } },
            { shardName: 'rs1', winningPlan: { stage: 'COLLSCAN' } },
          ],
        },
        rejectedPlans: [],
      },
    });
    expect(summary.winningPlan).toMatchObject({
      stage: 'SHARD_MERGE',
      collectionScan: true,
      children: [
        { stage: 'shard rs0', children: [{ stage: 'IXSCAN' }] },
        { stage: 'shard rs1', children: [{ stage: 'COLLSCAN' }] },
      ],
    });
  });

  it('gives an empty summary for output it does not know', () => {
    expect(explain({ ok: int(1) })).toEqual({
      winningPlan: null,
      rejectedPlans: [],
      totals: {},
      pipeline: [],
      collectionScan: false,
    });
  });
});
