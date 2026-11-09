// SPDX-License-Identifier: GPL-3.0-or-later

import type { PlanNode } from './explain-plan';

/*
 * Places a plan's nodes for drawing, top down: the plan's root at the top and
 * its inputs below, each subtree side by side and its parent centred above
 * it. Plans are trees, so this simple tidy layout is enough; no graph layout
 * library is needed. A node with many inputs shows the first few and one
 * "more" box, unless it is expanded.
 */

export interface LayoutOptions {
  nodeWidth: number;
  nodeHeight: number;
  /** Space between neighbours, and between levels. */
  gapX: number;
  gapY: number;
  /** Inputs shown before the rest fold into one box. */
  maxChildren: number;
  /** Nodes whose inputs are all shown. */
  expanded?: ReadonlySet<string>;
}

export interface PlacedNode {
  /** The node's id, or `<parent id>+more` for a folded box. */
  id: string;
  /** Null for a folded box. */
  node: PlanNode | null;
  /** For a folded box: how many inputs it stands for. */
  hidden?: number;
  /** Top-left corner. */
  x: number;
  y: number;
  depth: number;
  /** The id of the node above, if any. */
  parentId?: string;
}

export interface PlanLayout {
  nodes: PlacedNode[];
  edges: { from: string; to: string }[];
  width: number;
  height: number;
}

interface Shape {
  id: string;
  node: PlanNode | null;
  hidden?: number;
  children: Shape[];
  width: number;
}

function shapeOf(tree: PlanNode, options: LayoutOptions): Shape {
  const all = tree.children;
  const folds = all.length > options.maxChildren && !options.expanded?.has(tree.id);
  const shown = folds ? all.slice(0, options.maxChildren) : all;
  const children = shown.map((child) => shapeOf(child, options));
  if (folds) {
    children.push({
      id: `${tree.id}+more`,
      node: null,
      hidden: all.length - shown.length,
      children: [],
      width: options.nodeWidth,
    });
  }
  const below =
    children.reduce((sum, child) => sum + child.width, 0) +
    Math.max(0, children.length - 1) * options.gapX;
  return { id: tree.id, node: tree, children, width: Math.max(options.nodeWidth, below) };
}

/** Places every node of a plan; the result's size is the drawing's. */
export function layoutPlan(root: PlanNode, options: LayoutOptions): PlanLayout {
  const nodes: PlacedNode[] = [];
  const edges: PlanLayout['edges'] = [];
  let deepest = 0;
  const place = (shape: Shape, left: number, depth: number, parentId?: string) => {
    deepest = Math.max(deepest, depth);
    const placed: PlacedNode = {
      id: shape.id,
      node: shape.node,
      x: left + (shape.width - options.nodeWidth) / 2,
      y: depth * (options.nodeHeight + options.gapY),
      depth,
      ...(shape.hidden !== undefined && { hidden: shape.hidden }),
      ...(parentId !== undefined && { parentId }),
    };
    nodes.push(placed);
    if (parentId !== undefined) edges.push({ from: parentId, to: shape.id });
    const below =
      shape.children.reduce((sum, child) => sum + child.width, 0) +
      Math.max(0, shape.children.length - 1) * options.gapX;
    let x = left + (shape.width - below) / 2;
    for (const child of shape.children) {
      place(child, x, depth + 1, shape.id);
      x += child.width + options.gapX;
    }
  };
  const shape = shapeOf(root, options);
  place(shape, 0, 0);
  return {
    nodes,
    edges,
    width: shape.width,
    height: (deepest + 1) * options.nodeHeight + deepest * options.gapY,
  };
}

export type PlanMove = 'up' | 'down' | 'previous' | 'next' | 'top';

/**
 * Where a key moves from a placed node: up to the stage it feeds, down to its
 * first input, to the previous or next input of the same stage, or to the top.
 * Undefined when there is nowhere to go.
 */
export function planNeighbour(layout: PlanLayout, id: string, move: PlanMove): string | undefined {
  const node = layout.nodes.find((placed) => placed.id === id);
  if (!node) return undefined;
  if (move === 'top') return layout.nodes[0]?.id;
  if (move === 'up') return node.parentId;
  if (move === 'down') return layout.nodes.find((placed) => placed.parentId === id)?.id;
  if (node.parentId === undefined) return undefined;
  const siblings = layout.nodes.filter((placed) => placed.parentId === node.parentId);
  const at = siblings.findIndex((placed) => placed.id === id);
  return siblings[move === 'previous' ? at - 1 : at + 1]?.id;
}
