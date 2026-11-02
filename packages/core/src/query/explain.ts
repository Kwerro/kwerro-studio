// SPDX-License-Identifier: GPL-3.0-or-later

import type { BsonValue } from '../ejson/value';
import { fieldOf } from '../ejson/value';

/*
 * A readable summary of a server's explain output: the winning plan as a
 * tree of stages with what each read and returned, the rejected plans, the
 * totals, and for a pipeline, its stages. It reads the shapes servers
 * write: the classic and the slot-based engines, sharded clusters, and
 * aggregations (whole, or with a `$cursor` stage and the stages after it).
 * Anything it does not know stays in the raw output, which the viewer also
 * shows; Milestone 9's explain viewer can replace this.
 */

/** One stage of a plan. */
export interface PlanStage {
  /** Its name, such as `IXSCAN` or `FETCH`; a shard's name for a shard's plan. */
  stage: string;
  /** Short facts about it: the index used, its key pattern, the direction. */
  details: { label: string; value: string }[];
  /** From execution statistics, when the explain has them. */
  nReturned?: number;
  keysExamined?: number;
  docsExamined?: number;
  executionTimeMillisEstimate?: number;
  /** Reads every document: worth a warning. */
  collectionScan: boolean;
  children: PlanStage[];
}

/** A stage of a pipeline after the part the query engine runs. */
export interface PipelineStageSummary {
  stage: string;
  nReturned?: number;
  executionTimeMillisEstimate?: number;
}

export interface ExplainTotals {
  nReturned?: number;
  executionTimeMillis?: number;
  totalKeysExamined?: number;
  totalDocsExamined?: number;
}

export interface ExplainSummary {
  namespace?: string;
  /** `classic` or `sbe` (slot-based), when the server says. */
  engine?: string;
  /** The plan that ran (or would run); null when the output has none (some pipelines). */
  winningPlan: PlanStage | null;
  rejectedPlans: PlanStage[];
  totals: ExplainTotals;
  /** For an aggregation: its stages after the query engine's part, in order. */
  pipeline: PipelineStageSummary[];
  /** Whether any stage of the winning plan reads the whole collection. */
  collectionScan: boolean;
}

/** Fields that lead to the stages below a stage, in either engine. */
const CHILD_FIELDS = ['inputStage', 'thenStage', 'elseStage', 'outerStage', 'innerStage'];
const CHILDREN_FIELDS = ['inputStages', 'shards'];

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

/** A key pattern on one line: `{ a: 1, b: -1 }`. */
function oneLine(value: BsonValue): string {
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
    default:
      return value.type;
  }
}

function details(node: BsonValue): PlanStage['details'] {
  const found: PlanStage['details'] = [];
  const indexName = text(fieldOf(node, 'indexName'));
  if (indexName) found.push({ label: 'index', value: indexName });
  const keyPattern = fieldOf(node, 'keyPattern');
  if (keyPattern?.type === 'document') found.push({ label: 'keys', value: oneLine(keyPattern) });
  const direction = text(fieldOf(node, 'direction'));
  if (direction) found.push({ label: 'direction', value: direction });
  const limit = number(fieldOf(node, 'limitAmount'));
  if (limit !== undefined) found.push({ label: 'limit', value: String(limit) });
  const skip = number(fieldOf(node, 'skipAmount'));
  if (skip !== undefined) found.push({ label: 'skip', value: String(skip) });
  return found;
}

/** A plan node as a stage, with its children. Depth is bounded, as BSON's is. */
function stageOf(node: BsonValue, depth = 0): PlanStage | null {
  if (node.type !== 'document' || depth > 100) return null;
  // A shard's entry: its name, then its own plan.
  const shardName = text(fieldOf(node, 'shardName'));
  if (shardName) {
    const plan = fieldOf(node, 'executionStages') ?? fieldOf(node, 'winningPlan') ?? undefined;
    const inner = plan ? stageOf(planRoot(plan), depth + 1) : null;
    return {
      stage: `shard ${shardName}`,
      details: [],
      collectionScan: inner?.collectionScan ?? false,
      children: inner ? [inner] : [],
      ...metrics(node),
    };
  }
  const name = text(fieldOf(node, 'stage'));
  if (!name) return null;
  const children: PlanStage[] = [];
  for (const field of CHILD_FIELDS) {
    const child = fieldOf(node, field);
    const stage = child ? stageOf(child, depth + 1) : null;
    if (stage) children.push(stage);
  }
  for (const field of CHILDREN_FIELDS) {
    const list = fieldOf(node, field);
    if (list?.type !== 'array') continue;
    for (const item of list.items) {
      const stage = stageOf(item, depth + 1);
      if (stage) children.push(stage);
    }
  }
  const scan = name === 'COLLSCAN';
  return {
    stage: name,
    details: details(node),
    collectionScan: scan || children.some((child) => child.collectionScan),
    children,
    ...metrics(node),
  };
}

function metrics(node: BsonValue): Partial<PlanStage> {
  const found: Partial<PlanStage> = {};
  const nReturned = number(fieldOf(node, 'nReturned'));
  if (nReturned !== undefined) found.nReturned = nReturned;
  const keys = number(fieldOf(node, 'keysExamined')) ?? number(fieldOf(node, 'totalKeysExamined'));
  if (keys !== undefined) found.keysExamined = keys;
  const docs = number(fieldOf(node, 'docsExamined')) ?? number(fieldOf(node, 'totalDocsExamined'));
  if (docs !== undefined) found.docsExamined = docs;
  const time =
    number(fieldOf(node, 'executionTimeMillisEstimate')) ??
    number(fieldOf(node, 'executionTimeMillis'));
  if (time !== undefined) found.executionTimeMillisEstimate = time;
  return found;
}

/** The slot-based engine nests the readable plan under `queryPlan`. */
function planRoot(plan: BsonValue): BsonValue {
  return fieldOf(plan, 'queryPlan') ?? plan;
}

/** The part of an explain the query engine wrote: whole, or inside a pipeline's `$cursor`. */
function queryPart(explain: BsonValue): BsonValue | undefined {
  if (fieldOf(explain, 'queryPlanner')) return explain;
  const stages = fieldOf(explain, 'stages');
  if (stages?.type !== 'array') return undefined;
  const first = stages.items[0];
  return first ? fieldOf(first, '$cursor') : undefined;
}

function totalsOf(executionStats: BsonValue | undefined): ExplainTotals {
  if (!executionStats) return {};
  const totals: ExplainTotals = {};
  const nReturned = number(fieldOf(executionStats, 'nReturned'));
  if (nReturned !== undefined) totals.nReturned = nReturned;
  const time = number(fieldOf(executionStats, 'executionTimeMillis'));
  if (time !== undefined) totals.executionTimeMillis = time;
  const keys = number(fieldOf(executionStats, 'totalKeysExamined'));
  if (keys !== undefined) totals.totalKeysExamined = keys;
  const docs = number(fieldOf(executionStats, 'totalDocsExamined'));
  if (docs !== undefined) totals.totalDocsExamined = docs;
  return totals;
}

/** The stages of a pipeline after its `$cursor` (or all of them, when none ran in the query engine). */
function pipelineStages(explain: BsonValue): PipelineStageSummary[] {
  const stages = fieldOf(explain, 'stages');
  if (stages?.type !== 'array') return [];
  return stages.items.flatMap((item): PipelineStageSummary[] => {
    if (item.type !== 'document') return [];
    const name = item.fields.find(([key]) => key.startsWith('$'))?.[0];
    if (!name || name === '$cursor') return [];
    const summary: PipelineStageSummary = { stage: name };
    const nReturned = number(fieldOf(item, 'nReturned'));
    if (nReturned !== undefined) summary.nReturned = nReturned;
    const time = number(fieldOf(item, 'executionTimeMillisEstimate'));
    if (time !== undefined) summary.executionTimeMillisEstimate = time;
    return [summary];
  });
}

/** Reads a server's explain output into a summary. */
export function explainSummary(explain: BsonValue): ExplainSummary {
  const query = queryPart(explain);
  const planner = query ? fieldOf(query, 'queryPlanner') : undefined;
  const execution = query ? fieldOf(query, 'executionStats') : undefined;
  const engine = text(fieldOf(explain, 'explainVersion')) === '2' ? 'sbe' : undefined;
  const winning = planner ? fieldOf(planner, 'winningPlan') : undefined;
  // Execution stages carry the numbers; the classic engine's mirror the plan's shape.
  const executionStages = execution ? fieldOf(execution, 'executionStages') : undefined;
  const tree =
    executionStages && !engine
      ? stageOf(executionStages)
      : winning
        ? stageOf(planRoot(winning))
        : null;
  const rejected = planner ? fieldOf(planner, 'rejectedPlans') : undefined;
  const namespace = planner ? text(fieldOf(planner, 'namespace')) : undefined;
  return {
    ...(namespace !== undefined && { namespace }),
    ...(engine !== undefined && { engine }),
    winningPlan: tree,
    rejectedPlans:
      rejected?.type === 'array'
        ? rejected.items.flatMap((plan) => {
            const stage = stageOf(planRoot(plan));
            return stage ? [stage] : [];
          })
        : [],
    totals: totalsOf(execution ?? fieldOf(explain, 'executionStats')),
    pipeline: pipelineStages(explain),
    collectionScan: tree?.collectionScan ?? false,
  };
}
