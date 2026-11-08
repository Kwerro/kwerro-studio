// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonValue } from '../ejson/value';
import { fieldOf } from '../ejson/value';

/*
 * Reads a server's explain output into one tree of plan nodes for the visual
 * viewer: what each stage returned, read and took, with what is worth a look
 * (collection scans, sorts in memory, spills, hot stages, many documents read
 * per document returned) marked on it. It reads the shapes servers write
 * (recorded from 7.0 and 8.2 servers in explain-fixtures):
 *
 * - classic plans, where execution stages mirror the plan;
 * - slot-based plans (`explainVersion` "2"): the readable `queryPlan` and the
 *   engine's own stages, joined by `planNodeId`;
 * - pipelines: a `$cursor` stage and the stages after it, drawn above it;
 * - sharded finds (`SHARD_MERGE` over each shard's plan) and sharded
 *   pipelines (each shard's explain, then the merging part).
 *
 * Anything it does not know stays in the raw output, which the viewer shows.
 */

export type PlanFlag = 'collectionScan' | 'examinesMany' | 'blockingSort' | 'spilled' | 'hot';

export type PlanDetailLabel =
  | 'index'
  | 'keys'
  | 'direction'
  | 'bounds'
  | 'multiKey'
  | 'filter'
  | 'sort'
  | 'limit'
  | 'skip'
  | 'from'
  | 'strategy'
  | 'indexesUsed'
  | 'collectionScans'
  | 'spills'
  | 'merge'
  | 'mergeShard';

export interface PlanNode {
  /** Its place in the tree, as child positions from the root: `0`, `0.1`, `0.1.0`. */
  id: string;
  /** The stage's name (`IXSCAN`, `$group`); a shard's name for a shard. */
  name: string;
  kind: 'stage' | 'pipeline' | 'shard' | 'merge';
  details: { label: PlanDetailLabel; value: string }[];
  nReturned?: number;
  keysExamined?: number;
  docsExamined?: number;
  /** The server's estimate, including the stages below. */
  timeMs?: number;
  /** Its own share of the time: its estimate less its inputs'. */
  selfTimeMs?: number;
  usedDisk?: boolean;
  spills?: number;
  flags: PlanFlag[];
  children: PlanNode[];
}

export interface PlanTotals {
  nReturned?: number;
  executionTimeMillis?: number;
  totalKeysExamined?: number;
  totalDocsExamined?: number;
}

/** A plan the planner tried, with what it did in its trial (`allPlansExecution`). */
export interface PlanCandidate {
  plan: PlanNode;
  winner: boolean;
  score?: number;
  nReturned?: number;
  keysExamined?: number;
  docsExamined?: number;
  timeMs?: number;
}

/** Something worth a look, on the node it is about. */
export interface PlanFinding {
  kind: PlanFlag;
  nodeId: string;
  /** Documents or keys read, and documents returned (`examinesMany`). */
  examined?: number;
  returned?: number;
  /** The node's own time and its share of the whole (`hot`). */
  selfTimeMs?: number;
  share?: number;
}

export interface ExplainPlan {
  namespace?: string;
  /** Which query engine ran: slot-based (`sbe`), classic, or both across shards. */
  engine?: 'classic' | 'sbe' | 'mixed';
  /** Whether the output has execution statistics (any verbosity above queryPlanner). */
  hasStats: boolean;
  /** The plan that ran, or would run; null when the output has none. */
  root: PlanNode | null;
  /** Plans the planner set aside, as written in `queryPlanner` (no statistics). */
  rejected: PlanNode[];
  /** With `allPlansExecution`: every plan tried, with its trial statistics. */
  candidates: PlanCandidate[];
  totals: PlanTotals;
  findings: PlanFinding[];
  /** The shards that answered, for a sharded collection. */
  shards: string[];
  /** The plan had more nodes than are drawn (MAX_NODES). */
  truncated: boolean;
}

/** A plan of more nodes than this is cut short: no real plan needs it, and drawing must stay quick. */
export const MAX_PLAN_NODES = 2_000;
const MAX_DEPTH = 100;
/** Detail values are cut at this length; the raw output has them whole. */
const MAX_DETAIL_LENGTH = 200;
/** A stage is hot when its own time is at least this share of the whole, and at least HOT_MIN_MS. */
const HOT_SHARE = 0.25;
const HOT_MIN_MS = 5;
/** More than this many keys or documents read, and more than EXAMINED_RATIO per document returned. */
const EXAMINED_MIN = 1_000;
const EXAMINED_RATIO = 10;

const CHILD_FIELDS = ['inputStage', 'thenStage', 'elseStage', 'outerStage', 'innerStage'];
const SCAN_STAGES = new Set(['COLLSCAN']);
/** Stages that return fewer documents than they read by design. */
const SUMMARISING_STAGES = new Set(['GROUP', 'COUNT', 'COUNT_SCAN', 'DISTINCT_SCAN']);
/** Equality lookups that read the foreign collection whole. */
const SCANNING_JOINS = new Set(['NestedLoopJoin', 'HashJoin']);
/** Slot-based stages that read documents; their `numReads` count them. */
const SBE_DOCUMENT_READS = new Set(['seek', 'scan']);

function number(value: BsonValue | undefined): number | undefined {
  if (!value) return undefined;
  if (value.type === 'int32' || value.type === 'int64' || value.type === 'double') {
    const parsed = Number(value.value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function text(value: BsonValue | undefined): string | undefined {
  return value?.type === 'string' ? value.value : undefined;
}

function cut(value: string): string {
  return value.length > MAX_DETAIL_LENGTH ? `${value.slice(0, MAX_DETAIL_LENGTH - 1)}…` : value;
}

/** A value on one line: `{ a: 1, b: -1 }`. */
export function oneLine(value: BsonValue): string {
  switch (value.type) {
    case 'document':
      return `{ ${value.fields.map(([key, field]) => `${key}: ${oneLine(field)}`).join(', ')} }`;
    case 'array':
      return `[${value.items.map(oneLine).join(', ')}]`;
    case 'string':
      return JSON.stringify(value.value);
    case 'int32':
    case 'int64':
    case 'double':
    case 'decimal128':
      return value.value;
    case 'boolean':
      return String(value.value);
    case 'null':
      return 'null';
    default:
      return value.type;
  }
}

/** Index bounds, one field after another: `a: (50, inf.]; b: [MinKey, MaxKey]`. */
function boundsText(bounds: BsonValue): string | undefined {
  // Ranges per field; a COUNT_SCAN's start and end keys are not ranges, and are left out.
  if (bounds.type !== 'document' || bounds.fields.length === 0) return undefined;
  if (bounds.fields.some(([, ranges]) => ranges.type !== 'array')) return undefined;
  return bounds.fields
    .map(([field, ranges]) => {
      const list = ranges.type === 'array' ? ranges.items.map((item) => text(item) ?? '') : [];
      return `${field}: ${list.join(', ')}`;
    })
    .join('; ');
}

function detailsOf(node: BsonValue): PlanNode['details'] {
  const found: PlanNode['details'] = [];
  const add = (label: PlanDetailLabel, value: string | undefined) => {
    if (value !== undefined && value !== '') found.push({ label, value: cut(value) });
  };
  const index = text(fieldOf(node, 'indexName'));
  add('index', index);
  const keyPattern = fieldOf(node, 'keyPattern') ?? fieldOf(node, 'indexKeyPattern');
  if (keyPattern?.type === 'document') add('keys', oneLine(keyPattern));
  add('direction', text(fieldOf(node, 'direction')) ?? text(fieldOf(node, 'scanDirection')));
  const bounds = fieldOf(node, 'indexBounds');
  if (bounds) add('bounds', boundsText(bounds));
  const multiKey = fieldOf(node, 'isMultiKey');
  if (multiKey?.type === 'boolean' && multiKey.value) add('multiKey', 'true');
  const filter = fieldOf(node, 'filter');
  if (filter?.type === 'document' && filter.fields.length > 0) add('filter', oneLine(filter));
  const sort = fieldOf(node, 'sortPattern');
  if (sort?.type === 'document') add('sort', oneLine(sort));
  const limit = number(fieldOf(node, 'limitAmount'));
  if (limit !== undefined) add('limit', String(limit));
  const skip = number(fieldOf(node, 'skipAmount'));
  if (skip !== undefined) add('skip', String(skip));
  add('from', text(fieldOf(node, 'foreignCollection')));
  add('strategy', text(fieldOf(node, 'strategy')));
  return found;
}

/** The numbers a stage reports, classic or slot-based. */
function metricsOf(node: BsonValue): Partial<PlanNode> {
  const found: Partial<PlanNode> = {};
  const nReturned = number(fieldOf(node, 'nReturned'));
  if (nReturned !== undefined) found.nReturned = nReturned;
  const keys = number(fieldOf(node, 'keysExamined')) ?? number(fieldOf(node, 'totalKeysExamined'));
  if (keys !== undefined) found.keysExamined = keys;
  const docs = number(fieldOf(node, 'docsExamined')) ?? number(fieldOf(node, 'totalDocsExamined'));
  if (docs !== undefined) found.docsExamined = docs;
  const time =
    number(fieldOf(node, 'executionTimeMillisEstimate')) ??
    number(fieldOf(node, 'executionTimeMillis'));
  if (time !== undefined) found.timeMs = time;
  const usedDisk = fieldOf(node, 'usedDisk');
  if (usedDisk?.type === 'boolean') found.usedDisk = usedDisk.value;
  const spills = number(fieldOf(node, 'spills'));
  if (spills !== undefined) found.spills = spills;
  return found;
}

/** Counts nodes as they are made, so a huge plan is cut short rather than drawn whole. */
class Budget {
  used = 0;
  truncated = false;
  take(): boolean {
    if (this.used >= MAX_PLAN_NODES) {
      this.truncated = true;
      return false;
    }
    this.used += 1;
    return true;
  }
}

function node(
  id: string,
  name: string,
  kind: PlanNode['kind'],
  rest: Partial<PlanNode> = {},
): PlanNode {
  return { id, name, kind, details: [], flags: [], children: [], ...rest };
}

/** A classic plan or execution tree, stage by stage. */
function classicTree(value: BsonValue, id: string, budget: Budget, depth = 0): PlanNode | null {
  if (value.type !== 'document' || depth > MAX_DEPTH) return null;
  const name = text(fieldOf(value, 'stage'));
  if (!name || !budget.take()) return null;
  const children: PlanNode[] = [];
  const inputs: BsonValue[] = [];
  for (const field of CHILD_FIELDS) {
    const child = fieldOf(value, field);
    if (child) inputs.push(child);
  }
  const list = fieldOf(value, 'inputStages');
  if (list?.type === 'array') inputs.push(...list.items);
  for (const input of inputs) {
    const child = classicTree(input, `${id}.${children.length}`, budget, depth + 1);
    if (child) children.push(child);
  }
  return node(id, name, 'stage', { details: detailsOf(value), children, ...metricsOf(value) });
}

/** What the slot-based engine's stages report for one plan node, gathered by `planNodeId`. */
interface SbeStats {
  /** The first (topmost) stage of the node: what the node returned, and its time. */
  top?: Partial<PlanNode>;
  keysExamined: number;
  docsExamined: number;
  usedDisk: boolean;
  spills: number;
}

function sbeStats(stages: BsonValue): Map<number, SbeStats> {
  const found = new Map<number, SbeStats>();
  const visit = (value: BsonValue, depth: number) => {
    if (value.type !== 'document' || depth > MAX_DEPTH * 4) return;
    const id = number(fieldOf(value, 'planNodeId'));
    if (id !== undefined) {
      const stats = found.get(id) ?? {
        keysExamined: 0,
        docsExamined: 0,
        usedDisk: false,
        spills: 0,
      };
      if (!stats.top) {
        const metrics = metricsOf(value);
        stats.top = {
          ...(metrics.nReturned !== undefined && { nReturned: metrics.nReturned }),
          ...(metrics.timeMs !== undefined && { timeMs: metrics.timeMs }),
        };
      }
      stats.keysExamined += number(fieldOf(value, 'keysExamined')) ?? 0;
      if (SBE_DOCUMENT_READS.has(text(fieldOf(value, 'stage')) ?? '')) {
        stats.docsExamined += number(fieldOf(value, 'numReads')) ?? 0;
      }
      const usedDisk = fieldOf(value, 'usedDisk');
      if (usedDisk?.type === 'boolean' && usedDisk.value) stats.usedDisk = true;
      stats.spills += number(fieldOf(value, 'spills')) ?? 0;
      found.set(id, stats);
    }
    for (const field of CHILD_FIELDS) {
      const child = fieldOf(value, field);
      if (child) visit(child, depth + 1);
    }
    const list = fieldOf(value, 'inputStages');
    if (list?.type === 'array') for (const item of list.items) visit(item, depth + 1);
  };
  visit(stages, 0);
  return found;
}

/** A slot-based plan: the readable `queryPlan`, with the engine's statistics joined by `planNodeId`. */
function sbeTree(
  queryPlan: BsonValue,
  stats: Map<number, SbeStats> | undefined,
  id: string,
  budget: Budget,
): PlanNode | null {
  const tree = classicTree(queryPlan, id, budget);
  if (!tree || !stats) return tree;
  const ids = new Map<string, number>();
  const collect = (value: BsonValue, at: string, depth: number) => {
    if (value.type !== 'document' || depth > MAX_DEPTH) return;
    const planNodeId = number(fieldOf(value, 'planNodeId'));
    if (planNodeId !== undefined) ids.set(at, planNodeId);
    let index = 0;
    const inputs: BsonValue[] = [];
    for (const field of CHILD_FIELDS) {
      const child = fieldOf(value, field);
      if (child) inputs.push(child);
    }
    const list = fieldOf(value, 'inputStages');
    if (list?.type === 'array') inputs.push(...list.items);
    for (const input of inputs) {
      if (input.type === 'document' && text(fieldOf(input, 'stage'))) {
        collect(input, `${at}.${index}`, depth + 1);
        index += 1;
      }
    }
  };
  collect(queryPlan, id, 0);
  const fill = (planNode: PlanNode) => {
    const planNodeId = ids.get(planNode.id);
    const found = planNodeId === undefined ? undefined : stats.get(planNodeId);
    if (found) {
      Object.assign(planNode, found.top);
      if (found.keysExamined > 0) planNode.keysExamined = found.keysExamined;
      if (found.docsExamined > 0) planNode.docsExamined = found.docsExamined;
      if (found.usedDisk) planNode.usedDisk = true;
      if (found.spills > 0) planNode.spills = found.spills;
    }
    planNode.children.forEach(fill);
  };
  fill(tree);
  return tree;
}

/** One plan: slot-based when the plan has a `queryPlan`, else classic, from execution stages when there are any. */
function planTree(
  winning: BsonValue | undefined,
  executionStages: BsonValue | undefined,
  id: string,
  budget: Budget,
): PlanNode | null {
  const queryPlan = winning ? fieldOf(winning, 'queryPlan') : undefined;
  if (queryPlan) {
    return sbeTree(queryPlan, executionStages ? sbeStats(executionStages) : undefined, id, budget);
  }
  if (executionStages) return classicTree(executionStages, id, budget);
  return winning ? classicTree(winning, id, budget) : null;
}

function totalsOf(execution: BsonValue | undefined): PlanTotals {
  if (!execution) return {};
  const totals: PlanTotals = {};
  const nReturned = number(fieldOf(execution, 'nReturned'));
  if (nReturned !== undefined) totals.nReturned = nReturned;
  const time = number(fieldOf(execution, 'executionTimeMillis'));
  if (time !== undefined) totals.executionTimeMillis = time;
  const keys = number(fieldOf(execution, 'totalKeysExamined'));
  if (keys !== undefined) totals.totalKeysExamined = keys;
  const docs = number(fieldOf(execution, 'totalDocsExamined'));
  if (docs !== undefined) totals.totalDocsExamined = docs;
  return totals;
}

/** The part of an explain the query engine wrote: whole, or inside a pipeline's `$cursor`. */
function queryPart(explain: BsonValue): BsonValue | undefined {
  if (fieldOf(explain, 'queryPlanner')) return explain;
  const stages = fieldOf(explain, 'stages');
  if (stages?.type !== 'array') return undefined;
  const first = stages.items[0];
  return first ? fieldOf(first, '$cursor') : undefined;
}

function stageName(stage: BsonValue): string | undefined {
  return stage.type === 'document'
    ? stage.fields.find(([key]) => key.startsWith('$'))?.[0]
    : undefined;
}

/** A pipeline stage after the query engine's part: its name, numbers and what it joined. */
function pipelineNode(stage: BsonValue, name: string): Omit<PlanNode, 'id' | 'children'> {
  const spec = fieldOf(stage, name);
  const details: PlanNode['details'] = [];
  if (name === '$lookup' && spec) {
    const from = text(fieldOf(spec, 'from'));
    if (from) details.push({ label: 'from', value: cut(from) });
  }
  const indexes = fieldOf(stage, 'indexesUsed');
  if (indexes?.type === 'array' && indexes.items.length > 0) {
    details.push({ label: 'indexesUsed', value: cut(indexes.items.map(oneLine).join(', ')) });
  }
  const scans = number(fieldOf(stage, 'collectionScans'));
  if (scans !== undefined) details.push({ label: 'collectionScans', value: String(scans) });
  if (name === '$sort' && spec) {
    const sortKey = fieldOf(spec, 'sortKey');
    if (sortKey?.type === 'document') details.push({ label: 'sort', value: cut(oneLine(sortKey)) });
  }
  const metrics = metricsOf(stage);
  return { name, kind: 'pipeline', details, flags: [], ...metrics };
}

/** Stages stacked so that each takes the one before as its input; the last is on top. */
function stack(
  stages: Omit<PlanNode, 'id' | 'children'>[],
  bottom: PlanNode | null,
  id: string,
  budget: Budget,
): PlanNode | null {
  // Built from the top down, so ids run from the root as everywhere else.
  const kept = stages.filter(() => budget.take());
  const build = (index: number, at: string): PlanNode | null => {
    if (index < 0) return bottom ? renumber(bottom, at) : null;
    const below = build(index - 1, `${at}.0`);
    const stage = kept[index];
    if (!stage) return below;
    return { ...stage, id: at, children: below ? [below] : [] };
  };
  return build(kept.length - 1, id);
}

/** The same tree with ids from a new place. */
function renumber(tree: PlanNode, id: string): PlanNode {
  return {
    ...tree,
    id,
    children: tree.children.map((child, index) => renumber(child, `${id}.${index}`)),
  };
}

interface Read {
  root: PlanNode | null;
  rejected: PlanNode[];
  candidates: PlanCandidate[];
  totals: PlanTotals;
  namespace?: string;
  engines: Set<'classic' | 'sbe'>;
  hasStats: boolean;
  shards: string[];
}

/** One unsharded explain, or one shard's. */
function readOne(explain: BsonValue, id: string, budget: Budget): Read {
  const query = queryPart(explain);
  const planner = query ? fieldOf(query, 'queryPlanner') : undefined;
  const execution = query ? fieldOf(query, 'executionStats') : undefined;
  const winning = planner ? fieldOf(planner, 'winningPlan') : undefined;
  const executionStages = execution ? fieldOf(execution, 'executionStages') : undefined;
  const engines = new Set<'classic' | 'sbe'>();
  const shards: string[] = [];
  let root: PlanNode | null = null;
  let shardNamespace: string | undefined;
  let shardRejected: PlanNode[] = [];

  const winningShards = winning ? fieldOf(winning, 'shards') : undefined;
  if (winning && winningShards?.type === 'array') {
    // A sharded find: SHARD_MERGE (or SINGLE_SHARD) over each shard's own plan.
    const executedShards = executionStages ? fieldOf(executionStages, 'shards') : undefined;
    const children: PlanNode[] = [];
    shardRejected = [];
    if (budget.take()) {
      for (const shard of winningShards.items) {
        const name = text(fieldOf(shard, 'shardName')) ?? '';
        const executed =
          executedShards?.type === 'array'
            ? executedShards.items.find((item) => text(fieldOf(item, 'shardName')) === name)
            : undefined;
        const shardWinning = fieldOf(shard, 'winningPlan');
        shardNamespace ??= text(fieldOf(shard, 'namespace'));
        const shardRejectedList = fieldOf(shard, 'rejectedPlans');
        if (shardRejectedList?.type === 'array') {
          shardRejectedList.items.forEach((plan, index) => {
            const tree = planTree(plan, undefined, `r${id}.${children.length}.${index}.0`, budget);
            if (tree) {
              shardRejected.push(
                node(`r${id}.${children.length}.${index}`, name, 'shard', { children: [tree] }),
              );
            }
          });
        }
        const shardStages = executed ? fieldOf(executed, 'executionStages') : undefined;
        engines.add(shardWinning && fieldOf(shardWinning, 'queryPlan') ? 'sbe' : 'classic');
        if (!budget.take()) break;
        const at = `${id}.${children.length}`;
        const plan = planTree(shardWinning, shardStages, `${at}.0`, budget);
        shards.push(name);
        children.push(
          node(at, name, 'shard', {
            ...(executed ? metricsOf(executed) : {}),
            children: plan ? [plan] : [],
          }),
        );
      }
      const merge = executionStages ?? winning;
      root = node(id, text(fieldOf(merge, 'stage')) ?? 'SHARD_MERGE', 'merge', {
        ...(executionStages ? metricsOf(executionStages) : {}),
        children,
      });
    }
  } else if (winning) {
    engines.add(fieldOf(winning, 'queryPlan') ? 'sbe' : 'classic');
    root = planTree(winning, executionStages, id, budget);
  }

  // A pipeline's stages after `$cursor` sit above the query's plan.
  const stages = fieldOf(explain, 'stages');
  if (stages?.type === 'array') {
    const after = stages.items.flatMap((item) => {
      const name = stageName(item);
      return name && name !== '$cursor' ? [pipelineNode(item, name)] : [];
    });
    if (after.length > 0) root = stack(after, root, id, budget);
  }

  const rejectedList = planner ? fieldOf(planner, 'rejectedPlans') : undefined;
  const rejected: PlanNode[] =
    rejectedList?.type === 'array' && rejectedList.items.length > 0
      ? rejectedList.items.flatMap((plan, index) => {
          const tree = planTree(plan, undefined, `r${id}.${index}`, budget);
          return tree ? [tree] : [];
        })
      : shardRejected;

  const all = execution ? fieldOf(execution, 'allPlansExecution') : undefined;
  const tried: PlanCandidate[] =
    all?.type === 'array'
      ? all.items.flatMap((item, index) => {
          const stagesOf = fieldOf(item, 'executionStages');
          const plan = stagesOf ? classicTree(stagesOf, `c${id}.${index}`, budget) : null;
          if (!plan) return [];
          const metrics = metricsOf(item);
          const score = number(fieldOf(item, 'score'));
          return [
            {
              plan,
              winner: false,
              ...(score !== undefined && { score }),
              ...(metrics.nReturned !== undefined && { nReturned: metrics.nReturned }),
              ...(metrics.keysExamined !== undefined && { keysExamined: metrics.keysExamined }),
              ...(metrics.docsExamined !== undefined && { docsExamined: metrics.docsExamined }),
              ...(metrics.timeMs !== undefined && { timeMs: metrics.timeMs }),
            },
          ];
        })
      : [];
  // The planner picks the best score; without scores, the first plan listed is the winner.
  const best = tried.reduce<PlanCandidate | undefined>(
    (found, candidate) =>
      !found || (candidate.score ?? -Infinity) > (found.score ?? -Infinity) ? candidate : found,
    undefined,
  );
  if (best) best.winner = true;

  const namespace = (planner ? text(fieldOf(planner, 'namespace')) : undefined) ?? shardNamespace;
  const totals = totalsOf(execution ?? fieldOf(explain, 'executionStats'));
  // A pipeline returns what its last stage does, not what its `$cursor` passed on.
  if (root?.kind === 'pipeline' && root.nReturned !== undefined) totals.nReturned = root.nReturned;
  return {
    root,
    rejected,
    candidates: tried,
    totals,
    ...(namespace !== undefined && { namespace }),
    engines,
    hasStats: execution !== undefined || stagesHaveStats(stages),
    shards,
  };
}

function stagesHaveStats(stages: BsonValue | undefined): boolean {
  return (
    stages?.type === 'array' &&
    stages.items.some((item) => number(fieldOf(item, 'nReturned')) !== undefined)
  );
}

/** A sharded pipeline: each shard's explain under a merge, then the merging stages. */
function readSharded(explain: BsonValue, shardsField: BsonValue, budget: Budget): Read {
  const engines = new Set<'classic' | 'sbe'>();
  const shards: string[] = [];
  const children: PlanNode[] = [];
  const rejected: PlanNode[] = [];
  const candidates: PlanCandidate[] = [];
  const totals: PlanTotals = {};
  let hasStats = false;
  let namespace: string | undefined;
  const mergeId = '0';
  // The merge is node 0 for now; it moves under the merging stages below.
  if (shardsField.type === 'document') {
    for (const [name, shardExplain] of shardsField.fields) {
      if (!budget.take()) break;
      const at = `${mergeId}.${children.length}`;
      const read = readOne(shardExplain, `${at}.0`, budget);
      read.engines.forEach((engine) => engines.add(engine));
      shards.push(name);
      hasStats ||= read.hasStats;
      namespace ??= read.namespace;
      const sum = (key: keyof PlanTotals) => {
        const value = read.totals[key];
        if (value === undefined) return;
        totals[key] =
          key === 'executionTimeMillis'
            ? Math.max(totals[key] ?? 0, value)
            : (totals[key] ?? 0) + value;
      };
      sum('nReturned');
      sum('executionTimeMillis');
      sum('totalKeysExamined');
      sum('totalDocsExamined');
      children.push(
        node(at, name, 'shard', {
          ...(read.totals.nReturned !== undefined && { nReturned: read.totals.nReturned }),
          ...(read.totals.executionTimeMillis !== undefined && {
            timeMs: read.totals.executionTimeMillis,
          }),
          ...(read.totals.totalKeysExamined !== undefined && {
            keysExamined: read.totals.totalKeysExamined,
          }),
          ...(read.totals.totalDocsExamined !== undefined && {
            docsExamined: read.totals.totalDocsExamined,
          }),
          children: read.root ? [read.root] : [],
        }),
      );
      rejected.push(
        ...read.rejected.map((plan, index) =>
          node(`r${at}.${index}`, name, 'shard', { children: [plan] }),
        ),
      );
      candidates.push(...read.candidates);
    }
  }
  const details: PlanNode['details'] = [];
  const mergeType = text(fieldOf(explain, 'mergeType'));
  if (mergeType) details.push({ label: 'merge', value: mergeType });
  const mergeShard = text(fieldOf(explain, 'mergeShardId'));
  if (mergeShard) details.push({ label: 'mergeShard', value: mergeShard });
  const merge = budget.take() ? node(mergeId, 'merge', 'merge', { details, children }) : null;
  // The merging part runs on the router or a shard, without statistics of its own.
  const split = fieldOf(explain, 'splitPipeline');
  const mergerPart = split ? fieldOf(split, 'mergerPart') : undefined;
  const merging =
    mergerPart?.type === 'array'
      ? mergerPart.items.flatMap((item) => {
          const name = stageName(item);
          return name ? [pipelineNode(item, name)] : [];
        })
      : [];
  const root = merging.length > 0 ? stack(merging, merge, '0', budget) : merge;
  return {
    root,
    rejected,
    candidates,
    totals,
    ...(namespace !== undefined && { namespace }),
    engines,
    hasStats,
    shards,
  };
}

/** Each node's own time: its estimate less the estimates of its inputs. Shards run side by side, so merges get none. */
function selfTimes(tree: PlanNode): void {
  tree.children.forEach(selfTimes);
  if (tree.timeMs === undefined || tree.kind === 'merge' || tree.kind === 'shard') return;
  const below = tree.children.reduce((sum, child) => sum + (child.timeMs ?? 0), 0);
  tree.selfTimeMs = Math.max(0, tree.timeMs - below);
}

function walk(tree: PlanNode, visit: (node: PlanNode) => void): void {
  visit(tree);
  tree.children.forEach((child) => walk(child, visit));
}

/** Marks what is worth a look, and lists it, most telling first. */
/** The roots of the query engine's plans: stages whose parent is not a stage (a pipeline stage, a shard, or none). */
function queryPlans(root: PlanNode): PlanNode[] {
  const found: PlanNode[] = [];
  const visit = (planNode: PlanNode, parentIsStage: boolean) => {
    if (planNode.kind === 'stage' && !parentIsStage) found.push(planNode);
    planNode.children.forEach((child) => visit(child, planNode.kind === 'stage'));
  };
  visit(root, false);
  return found;
}

/**
 * What a query plan returned before any grouping or counting: reading many
 * documents to make a few groups is what a group is for. Single inputs
 * without numbers are passed through.
 */
function returnedBy(plan: PlanNode): number | undefined {
  let at: PlanNode | undefined = plan;
  while (at) {
    if (!SUMMARISING_STAGES.has(at.name) && at.nReturned !== undefined) return at.nReturned;
    at = at.children.length === 1 ? at.children[0] : undefined;
  }
  return undefined;
}

function findingsOf(root: PlanNode | null, totals: PlanTotals): PlanFinding[] {
  if (!root) return [];
  const findings: PlanFinding[] = [];
  const flag = (planNode: PlanNode, finding: PlanFinding) => {
    if (!planNode.flags.includes(finding.kind)) planNode.flags.push(finding.kind);
    findings.push(finding);
  };

  walk(root, (planNode) => {
    const strategy = planNode.details.find((detail) => detail.label === 'strategy')?.value;
    const scans = planNode.details.find((detail) => detail.label === 'collectionScans')?.value;
    if (
      SCAN_STAGES.has(planNode.name) ||
      (strategy !== undefined && SCANNING_JOINS.has(strategy)) ||
      (scans !== undefined && Number(scans) > 0)
    ) {
      flag(planNode, { kind: 'collectionScan', nodeId: planNode.id });
    }
  });

  // Many read per document returned, judged per query plan (each shard's on its own).
  for (const plan of queryPlans(root)) {
    const returned = returnedBy(plan);
    if (returned === undefined) continue;
    let most: PlanNode | undefined;
    let examined = 0;
    walk(plan, (planNode) => {
      const read = Math.max(planNode.keysExamined ?? 0, planNode.docsExamined ?? 0);
      if (read > examined) {
        most = planNode;
        examined = read;
      }
    });
    if (most && examined > EXAMINED_MIN && examined > EXAMINED_RATIO * Math.max(returned, 1)) {
      flag(most, { kind: 'examinesMany', nodeId: most.id, examined, returned });
    }
  }

  walk(root, (planNode) => {
    if (planNode.name === 'SORT' || planNode.name === '$sort') {
      flag(planNode, { kind: 'blockingSort', nodeId: planNode.id });
    }
    if (planNode.usedDisk === true || (planNode.spills ?? 0) > 0) {
      flag(planNode, { kind: 'spilled', nodeId: planNode.id });
    }
  });

  const whole = totals.executionTimeMillis ?? root.timeMs;
  if (whole !== undefined && whole > 0) {
    walk(root, (planNode) => {
      const self = planNode.selfTimeMs;
      if (self === undefined || self < HOT_MIN_MS || self < HOT_SHARE * whole) return;
      flag(planNode, {
        kind: 'hot',
        nodeId: planNode.id,
        selfTimeMs: self,
        share: Math.min(1, self / whole),
      });
    });
  }
  return findings;
}

/** Reads a server's explain output (as canonical Extended JSON, parsed) into a plan to draw. */
export function readExplain(explain: BsonValue): ExplainPlan {
  const budget = new Budget();
  const shardsField = fieldOf(explain, 'shards');
  const read =
    shardsField?.type === 'document'
      ? readSharded(explain, shardsField, budget)
      : readOne(explain, '0', budget);
  if (read.root) selfTimes(read.root);
  const findings = findingsOf(read.root, read.totals);
  const engine =
    read.engines.size > 1
      ? 'mixed'
      : read.engines.has('sbe')
        ? 'sbe'
        : read.engines.size
          ? 'classic'
          : undefined;
  return {
    ...(read.namespace !== undefined && { namespace: read.namespace }),
    ...(engine !== undefined && { engine }),
    hasStats: read.hasStats,
    root: read.root,
    rejected: read.rejected,
    candidates: read.candidates,
    totals: read.totals,
    findings,
    shards: read.shards,
    truncated: budget.truncated,
  };
}
