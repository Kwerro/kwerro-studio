// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { parseCanonical } from '../ejson/value';
import { MAX_PLAN_NODES, readExplain, type PlanNode } from './explain-plan';
// Recorded from real servers (7.0.30, 8.2.6, and an 8.2.6 cluster of two shards);
// host names, server parameters and the command were taken out.
import agg70Group from './explain-fixtures/7.0-agg-group.executionStats.json?raw';
import agg70Lookup from './explain-fixtures/7.0-agg-lookup.executionStats.json?raw';
import find70SortLimit from './explain-fixtures/7.0-find-ixscan-sort-limit.executionStats.json?raw';
import aggClassicStages from './explain-fixtures/8.2-agg-classic-stages.executionStats.json?raw';
import aggGroup from './explain-fixtures/8.2-agg-group.executionStats.json?raw';
import aggGroupPlanner from './explain-fixtures/8.2-agg-group.queryPlanner.json?raw';
import aggLookup from './explain-fixtures/8.2-agg-lookup.executionStats.json?raw';
import aggUnwindFacet from './explain-fixtures/8.2-agg-unwind-facet.executionStats.json?raw';
import count from './explain-fixtures/8.2-count.executionStats.json?raw';
import distinct from './explain-fixtures/8.2-distinct.executionStats.json?raw';
import findSortLimit from './explain-fixtures/8.2-find-ixscan-sort-limit.executionStats.json?raw';
import findCollscan from './explain-fixtures/8.2-find-collscan.executionStats.json?raw';
import findOrBranches from './explain-fixtures/8.2-find-or-branches.executionStats.json?raw';
import findAllPlans from './explain-fixtures/8.2-find-or-rejected.allPlansExecution.json?raw';
import findPlanner from './explain-fixtures/8.2-find-or-rejected.queryPlanner.json?raw';
import shardedAggGroup from './explain-fixtures/8.2-sharded-agg-group.executionStats.json?raw';
import shardedAggLookup from './explain-fixtures/8.2-sharded-agg-lookup.executionStats.json?raw';
import shardedAggSort from './explain-fixtures/8.2-sharded-agg-sort-limit.executionStats.json?raw';
import shardedCount from './explain-fixtures/8.2-sharded-count.executionStats.json?raw';
import shardedFind from './explain-fixtures/8.2-sharded-find-collscan.executionStats.json?raw';
import shardedSortPlanner from './explain-fixtures/8.2-sharded-find-ixscan-sort-limit.queryPlanner.json?raw';
import shardedTargeted from './explain-fixtures/8.2-sharded-find-targeted.executionStats.json?raw';

/** A recorded fixture (text) or an explain written here (a value). */
const read = (value: unknown) =>
  readExplain(parseCanonical(typeof value === 'string' ? value : JSON.stringify(value)));
const int = (n: number) => ({ $numberInt: String(n) });

/** The tree as `name` lines, indented, for comparing shapes. */
function shape(tree: PlanNode | null, depth = 0): string[] {
  if (!tree) return [];
  return [
    `${'  '.repeat(depth)}${tree.name}`,
    ...tree.children.flatMap((child) => shape(child, depth + 1)),
  ];
}

function find(tree: PlanNode | null, id: string): PlanNode | undefined {
  if (!tree) return undefined;
  if (tree.id === id) return tree;
  for (const child of tree.children) {
    const found = find(child, id);
    if (found) return found;
  }
  return undefined;
}

const detail = (planNode: PlanNode | undefined, label: string) =>
  planNode?.details.find((item) => item.label === label)?.value;

describe('readExplain, classic plans', () => {
  it('marks a collection scan that reads far more than it returns', () => {
    const plan = read(findCollscan);
    expect(plan).toMatchObject({
      namespace: 'probe.orders',
      engine: 'classic',
      hasStats: true,
      totals: {
        nReturned: 400,
        totalDocsExamined: 20_000,
        totalKeysExamined: 0,
      },
    });
    expect(plan.root).toMatchObject({
      id: '0',
      name: 'COLLSCAN',
      kind: 'stage',
      nReturned: 400,
      docsExamined: 20_000,
      flags: ['collectionScan', 'examinesMany'],
    });
    expect(detail(plan.root ?? undefined, 'filter')).toBe('{ c: { $eq: "s3" } }');
    expect(plan.findings).toEqual([
      { kind: 'collectionScan', nodeId: '0' },
      { kind: 'examinesMany', nodeId: '0', examined: 20_000, returned: 400 },
    ]);
  });

  it('reads an index scan the same way on 7.0 and 8.2, with bounds and the rejected plans', () => {
    for (const fixture of [find70SortLimit, findSortLimit]) {
      const plan = read(fixture);
      expect(shape(plan.root)).toEqual(['LIMIT', '  FETCH', '    IXSCAN']);
      const scan = find(plan.root, '0.0.0');
      expect(scan).toMatchObject({ nReturned: 25, keysExamined: 25 });
      expect(detail(scan, 'index')).toBe('b_1');
      expect(detail(scan, 'keys')).toBe('{ b: 1 }');
      expect(detail(scan, 'bounds')).toBe('b: [MinKey, MaxKey]');
      expect(detail(plan.root ?? undefined, 'limit')).toBe('10');
      expect(plan.rejected).toHaveLength(2);
      expect(plan.findings).toEqual([]);
    }
  });

  it('gives a pipeline the number its last stage returned, with the stages above the query', () => {
    const plan = read(agg70Group);
    expect(shape(plan.root)).toEqual(['$group', '  PROJECTION_COVERED', '    IXSCAN']);
    expect(plan.root).toMatchObject({ kind: 'pipeline', nReturned: 7 });
    expect(plan.totals.nReturned).toBe(7);
    // Reading 2,000 keys to make 7 groups is what a group does.
    expect(plan.findings).toEqual([]);
  });

  it('shows what a $lookup used, and marks it only when it scanned', () => {
    const plan = read(agg70Lookup);
    expect(plan.root?.name).toBe('$lookup');
    expect(detail(plan.root ?? undefined, 'from')).toBe('custs');
    expect(detail(plan.root ?? undefined, 'indexesUsed')).toBe('"_id_"');
    expect(detail(plan.root ?? undefined, 'collectionScans')).toBe('0');
    expect(plan.findings).toEqual([]);

    const scanning = read({
      stages: [
        { $cursor: { queryPlanner: { winningPlan: { stage: 'COLLSCAN' } } } },
        {
          $lookup: { from: 'custs', as: 'c' },
          collectionScans: int(200),
          nReturned: int(200),
        },
      ],
    });
    expect(scanning.root?.flags).toEqual(['collectionScan']);
  });

  it('marks a sort in memory, and many read per document returned under it', () => {
    const plan = read(aggClassicStages);
    expect(shape(plan.root)).toEqual([
      '$addFields',
      '  PROJECTION_SIMPLE',
      '    SKIP',
      '      SORT',
      '        FETCH',
      '          IXSCAN',
    ]);
    expect(plan.findings.map(({ kind, nodeId }) => [kind, nodeId])).toEqual([
      ['examinesMany', '0.0.0.0.0'],
      ['blockingSort', '0.0.0.0'],
    ]);
    expect(detail(find(plan.root, '0.0.0.0'), 'sort')).toBe('{ c: 1 }');
  });

  it("works out each stage's own time, and marks the hot ones", () => {
    const plan = read(aggUnwindFacet);
    expect(plan.root).toMatchObject({ name: '$facet', timeMs: 13, selfTimeMs: 5 });
    expect(find(plan.root, '0.0')).toMatchObject({ name: '$unwind', timeMs: 8, selfTimeMs: 8 });
    expect(plan.findings).toContainEqual({
      kind: 'hot',
      nodeId: '0.0',
      selfTimeMs: 8,
      share: 8 / 13,
    });
    expect(plan.findings).toContainEqual({ kind: 'collectionScan', nodeId: '0.0.0.0' });
  });

  it('leaves out start and end keys, which are not ranges, and does not mark counts', () => {
    const plan = read(count);
    expect(shape(plan.root)).toEqual(['COUNT', '  COUNT_SCAN']);
    expect(detail(find(plan.root, '0.0'), 'bounds')).toBeUndefined();
    expect(plan.findings).toEqual([]);
    expect(read(distinct).findings).toEqual([]);
  });

  it('draws every branch of an $or', () => {
    expect(shape(read(findOrBranches).root)).toEqual([
      'SUBPLAN',
      '  FETCH',
      '    OR',
      '      IXSCAN',
      '      IXSCAN',
    ]);
  });

  it('lists every plan tried, with its trial numbers, and picks the winner by score', () => {
    const plan = read(findAllPlans);
    expect(plan.rejected).toHaveLength(2);
    expect(plan.candidates).toHaveLength(3);
    expect(plan.candidates.filter((candidate) => candidate.winner)).toHaveLength(1);
    const winner = plan.candidates.find((candidate) => candidate.winner);
    expect(winner).toMatchObject({ nReturned: 28, keysExamined: 28, docsExamined: 28 });
    expect(Math.max(...plan.candidates.map((candidate) => candidate.score ?? 0))).toBe(
      winner?.score,
    );
    expect(winner?.plan.id.startsWith('c')).toBe(true);
  });

  it('has no numbers for queryPlanner', () => {
    const plan = read(findPlanner);
    expect(plan.hasStats).toBe(false);
    expect(plan.totals).toEqual({});
    expect(plan.root?.nReturned).toBeUndefined();
    expect(plan.rejected).toHaveLength(2);
  });
});

describe('readExplain, slot-based plans', () => {
  it('joins the readable plan to the engine’s numbers by planNodeId', () => {
    const plan = read(aggGroup);
    expect(plan.engine).toBe('sbe');
    expect(shape(plan.root)).toEqual(['GROUP', '  PROJECTION_COVERED', '    IXSCAN']);
    expect(plan.root).toMatchObject({ nReturned: 7, timeMs: 0 });
    expect(find(plan.root, '0.0.0')).toMatchObject({ nReturned: 2000, keysExamined: 2000 });
    // A node no engine stage reports keeps no numbers.
    expect(find(plan.root, '0.0')?.nReturned).toBeUndefined();
    expect(plan.findings).toEqual([]);
  });

  it('counts documents read by seeks, and shows how a lookup joined', () => {
    const plan = read(aggLookup);
    expect(shape(plan.root)).toEqual(['EQ_LOOKUP', '  FETCH', '    IXSCAN']);
    expect(plan.root).toMatchObject({ nReturned: 200, keysExamined: 200, docsExamined: 200 });
    expect(find(plan.root, '0.0')).toMatchObject({ docsExamined: 200 });
    expect(detail(plan.root ?? undefined, 'from')).toBe('probe.custs');
    expect(detail(plan.root ?? undefined, 'strategy')).toBe('IndexedLoopJoin');
    expect(plan.findings).toEqual([]);
  });

  it('marks a join that reads the other collection whole, and a group that spilled', () => {
    const plan = read({
      explainVersion: '2',
      queryPlanner: {
        winningPlan: {
          queryPlan: {
            stage: 'GROUP',
            planNodeId: int(2),
            inputStage: {
              stage: 'EQ_LOOKUP',
              planNodeId: int(1),
              strategy: 'HashJoin',
              foreignCollection: 'db.other',
            },
          },
        },
      },
      executionStats: {
        nReturned: int(1),
        executionStages: {
          stage: 'group',
          planNodeId: int(2),
          nReturned: int(1),
          usedDisk: true,
          spills: int(3),
          inputStage: { stage: 'hj', planNodeId: int(1), nReturned: int(5) },
        },
      },
    });
    expect(plan.root).toMatchObject({ usedDisk: true, spills: 3, flags: ['spilled'] });
    expect(find(plan.root, '0.0')?.flags).toEqual(['collectionScan']);
  });

  it('keeps the plan without numbers for queryPlanner', () => {
    const plan = read(aggGroupPlanner);
    expect(plan.engine).toBe('sbe');
    expect(plan.hasStats).toBe(false);
    expect(shape(plan.root)).toEqual(['GROUP', '  PROJECTION_COVERED', '    IXSCAN']);
  });
});

describe('readExplain, sharded collections', () => {
  it('puts each shard’s plan under the merge, and judges each shard on its own', () => {
    const plan = read(shardedFind);
    expect(plan.namespace).toBe('probe.orders');
    expect(plan.shards).toEqual(['s1', 's2']);
    expect(shape(plan.root)).toEqual([
      'SHARD_MERGE',
      '  s1',
      '    SHARDING_FILTER',
      '      COLLSCAN',
      '  s2',
      '    SHARDING_FILTER',
      '      COLLSCAN',
    ]);
    expect(plan.root).toMatchObject({ kind: 'merge', nReturned: 400, docsExamined: 20_000 });
    expect(find(plan.root, '0.0')).toMatchObject({ kind: 'shard', nReturned: 205 });
    // Shards run side by side, so neither they nor the merge get a time of their own.
    expect(plan.root?.selfTimeMs).toBeUndefined();
    expect(find(plan.root, '0.0')?.selfTimeMs).toBeUndefined();
    expect(plan.findings.map(({ kind, nodeId }) => [kind, nodeId])).toEqual([
      ['collectionScan', '0.0.0.0'],
      ['collectionScan', '0.1.0.0'],
      ['examinesMany', '0.0.0.0'],
      ['examinesMany', '0.1.0.0'],
    ]);
  });

  it('reads a find sent to one shard, a count, and plans without numbers', () => {
    expect(shape(read(shardedTargeted).root)).toEqual([
      'SINGLE_SHARD',
      '  s2',
      '    EXPRESS_IXSCAN',
    ]);
    expect(read(shardedCount).root).toMatchObject({ name: 'SHARD_MERGE', keysExamined: 200 });
    const planner = read(shardedSortPlanner);
    expect(planner.root?.name).toBe('SHARD_MERGE_SORT');
    expect(planner.findings.map(({ kind }) => kind)).toEqual(['blockingSort', 'blockingSort']);
  });

  it('draws a sharded pipeline: the merging stages over each shard’s explain', () => {
    const plan = read(shardedAggGroup);
    expect(plan.engine).toBe('sbe');
    expect(plan.shards).toEqual(['s1', 's2']);
    expect(shape(plan.root).slice(0, 4)).toEqual([
      '$group',
      '  $mergeCursors',
      '    merge',
      '      s1',
    ]);
    expect(detail(find(plan.root, '0.0.0'), 'merge')).toBe('router');
    // Totals add up across shards; the slowest shard is the time.
    expect(plan.totals).toEqual({
      nReturned: 14,
      executionTimeMillis: 1,
      totalKeysExamined: 2000,
      totalDocsExamined: 2000,
    });
    expect(find(plan.root, '0.0.0.0')).toMatchObject({ kind: 'shard', name: 's1', nReturned: 7 });
  });

  it('names the shard that merges, and finds scans and sorts in each shard', () => {
    const lookup = read(shardedAggLookup);
    expect(detail(find(lookup.root, '0.0.0'), 'merge')).toBe('specificShard');
    expect(detail(find(lookup.root, '0.0.0'), 'mergeShard')).toBe('s1');
    const sorted = read(shardedAggSort);
    expect(sorted.findings.filter(({ kind }) => kind === 'collectionScan')).toHaveLength(2);
    expect(sorted.findings.filter(({ kind }) => kind === 'blockingSort')).toHaveLength(2);
  });

  it('says the engines differ when shards differ', () => {
    const plan = read({
      queryPlanner: {
        winningPlan: {
          stage: 'SHARD_MERGE',
          shards: [
            { shardName: 'a', winningPlan: { queryPlan: { stage: 'IXSCAN', planNodeId: int(1) } } },
            { shardName: 'b', winningPlan: { stage: 'IXSCAN' } },
          ],
        },
      },
    });
    expect(plan.engine).toBe('mixed');
  });
});

describe('readExplain, limits', () => {
  it('cuts a huge plan short and says so', () => {
    const branches = Array.from({ length: MAX_PLAN_NODES + 10 }, () => ({ stage: 'IXSCAN' }));
    const plan = read({ queryPlanner: { winningPlan: { stage: 'OR', inputStages: branches } } });
    expect(plan.truncated).toBe(true);
    expect(plan.root?.children.length).toBe(MAX_PLAN_NODES - 1);
  });

  it('does not mark a stage hot below 5 ms', () => {
    const plan = read({
      queryPlanner: { winningPlan: { stage: 'COLLSCAN' } },
      executionStats: {
        executionTimeMillis: int(4),
        executionStages: { stage: 'COLLSCAN', executionTimeMillisEstimate: int(4) },
      },
    });
    expect(plan.findings.map(({ kind }) => kind)).toEqual(['collectionScan']);
  });

  it('reads nothing from output it does not know', () => {
    expect(read({ ok: 1 })).toEqual({
      hasStats: false,
      root: null,
      rejected: [],
      candidates: [],
      totals: {},
      findings: [],
      shards: [],
      truncated: false,
    });
  });
});
