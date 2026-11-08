// SPDX-License-Identifier: GPL-3.0-or-later

import type { ExplainPlan, PlanFlag, PlanNode, PlanTotals } from './explain-plan';

/*
 * Two explains of the same query side by side, such as before and after an
 * index: their totals with the change, what is worth a look in each, and
 * whether the plans have the same shape. Stages are matched by their place in
 * the tree and their name, so a plan that changed shape matches only where it
 * did not.
 */

export type TotalKey = keyof PlanTotals;

export interface TotalComparison {
  key: TotalKey;
  before?: number;
  after?: number;
  /** after / before; undefined when either is missing or before is 0. */
  ratio?: number;
}

export interface StageComparison {
  id: string;
  name: string;
  before: PlanNode;
  after: PlanNode;
}

export interface ExplainComparison {
  totals: TotalComparison[];
  /** Marks in the first explain that the second no longer has, and the other way round. */
  gone: PlanFlag[];
  added: PlanFlag[];
  /** Whether both trees have the same stages in the same places. */
  sameShape: boolean;
  /** Stages found in both, at the same place with the same name. */
  stages: StageComparison[];
}

const TOTAL_KEYS: TotalKey[] = [
  'nReturned',
  'totalKeysExamined',
  'totalDocsExamined',
  'executionTimeMillis',
];

function flagsOf(plan: ExplainPlan): Set<PlanFlag> {
  return new Set(plan.findings.map((finding) => finding.kind));
}

function index(tree: PlanNode | null, into = new Map<string, PlanNode>()): Map<string, PlanNode> {
  if (!tree) return into;
  into.set(tree.id, tree);
  tree.children.forEach((child) => index(child, into));
  return into;
}

export function compareExplains(before: ExplainPlan, after: ExplainPlan): ExplainComparison {
  const totals = TOTAL_KEYS.map((key): TotalComparison => {
    const a = before.totals[key];
    const b = after.totals[key];
    return {
      key,
      ...(a !== undefined && { before: a }),
      ...(b !== undefined && { after: b }),
      ...(a !== undefined && b !== undefined && a !== 0 && { ratio: b / a }),
    };
  });
  const flagsBefore = flagsOf(before);
  const flagsAfter = flagsOf(after);
  const nodesBefore = index(before.root);
  const nodesAfter = index(after.root);
  const stages: StageComparison[] = [];
  for (const [id, node] of nodesBefore) {
    const other = nodesAfter.get(id);
    if (other && other.name === node.name)
      stages.push({ id, name: node.name, before: node, after: other });
  }
  return {
    totals,
    gone: [...flagsBefore].filter((flag) => !flagsAfter.has(flag)),
    added: [...flagsAfter].filter((flag) => !flagsBefore.has(flag)),
    sameShape: nodesBefore.size === nodesAfter.size && stages.length === nodesBefore.size,
    stages,
  };
}
