// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { layoutPlan, planNeighbour, type LayoutOptions } from './explain-layout';
import type { PlanNode } from './explain-plan';

const OPTIONS: LayoutOptions = {
  nodeWidth: 100,
  nodeHeight: 40,
  gapX: 20,
  gapY: 30,
  maxChildren: 3,
};

function plan(id: string, children: PlanNode[] = []): PlanNode {
  return { id, name: id, kind: 'stage', details: [], flags: [], children };
}

const at = (layout: ReturnType<typeof layoutPlan>, id: string) =>
  layout.nodes.find((node) => node.id === id);

describe('layoutPlan', () => {
  it('stacks a chain of stages, top down', () => {
    const layout = layoutPlan(plan('0', [plan('0.0', [plan('0.0.0')])]), OPTIONS);
    expect(layout.nodes.map(({ id, x, y, depth }) => [id, x, y, depth])).toEqual([
      ['0', 0, 0, 0],
      ['0.0', 0, 70, 1],
      ['0.0.0', 0, 140, 2],
    ]);
    expect(layout.edges).toEqual([
      { from: '0', to: '0.0' },
      { from: '0.0', to: '0.0.0' },
    ]);
    expect(layout).toMatchObject({ width: 100, height: 40 * 3 + 30 * 2 });
  });

  it('puts inputs side by side and centres their parent above them', () => {
    const layout = layoutPlan(plan('0', [plan('0.0'), plan('0.1')]), OPTIONS);
    expect(at(layout, '0.0')).toMatchObject({ x: 0, y: 70, parentId: '0' });
    expect(at(layout, '0.1')).toMatchObject({ x: 120, y: 70 });
    expect(at(layout, '0')?.x).toBe(60);
    expect(layout.width).toBe(220);
  });

  it('gives a wide subtree its room, so neighbours never overlap', () => {
    const layout = layoutPlan(
      plan('0', [plan('0.0', [plan('0.0.0'), plan('0.0.1')]), plan('0.1')]),
      OPTIONS,
    );
    expect(at(layout, '0.0')?.x).toBe(60);
    expect(at(layout, '0.1')?.x).toBe(240);
    const byRow = new Map<number, number[]>();
    for (const node of layout.nodes) byRow.set(node.y, [...(byRow.get(node.y) ?? []), node.x]);
    for (const xs of byRow.values()) {
      const sorted = [...xs].sort((a, b) => a - b);
      sorted
        .slice(1)
        .forEach((x, index) => expect(x - (sorted[index] ?? 0)).toBeGreaterThanOrEqual(120));
    }
  });

  it('folds inputs past the limit into one box, unless the node is expanded', () => {
    const many = plan(
      '0',
      Array.from({ length: 5 }, (_, index) => plan(`0.${index}`)),
    );
    const folded = layoutPlan(many, OPTIONS);
    expect(folded.nodes.map(({ id }) => id)).toEqual(['0', '0.0', '0.1', '0.2', '0+more']);
    expect(at(folded, '0+more')).toMatchObject({ node: null, hidden: 2, parentId: '0' });
    const expanded = layoutPlan(many, { ...OPTIONS, expanded: new Set(['0']) });
    expect(expanded.nodes).toHaveLength(6);
    expect(expanded.nodes.some(({ node }) => node === null)).toBe(false);
  });
});

describe('planNeighbour', () => {
  const layout = layoutPlan(
    plan('0', [plan('0.0', [plan('0.0.0')]), plan('0.1'), plan('0.2')]),
    OPTIONS,
  );

  it('moves up to the stage fed, and down to the first input', () => {
    expect(planNeighbour(layout, '0.0.0', 'up')).toBe('0.0');
    expect(planNeighbour(layout, '0', 'up')).toBeUndefined();
    expect(planNeighbour(layout, '0', 'down')).toBe('0.0');
    expect(planNeighbour(layout, '0.1', 'down')).toBeUndefined();
  });

  it('moves between inputs of one stage, never across stages, and to the top', () => {
    expect(planNeighbour(layout, '0.0', 'next')).toBe('0.1');
    expect(planNeighbour(layout, '0.2', 'next')).toBeUndefined();
    expect(planNeighbour(layout, '0.1', 'previous')).toBe('0.0');
    expect(planNeighbour(layout, '0.0.0', 'next')).toBeUndefined();
    expect(planNeighbour(layout, '0', 'previous')).toBeUndefined();
    expect(planNeighbour(layout, '0.0.0', 'top')).toBe('0');
  });

  it('reaches a folded box like any input', () => {
    const many = layoutPlan(
      plan(
        '0',
        Array.from({ length: 5 }, (_, index) => plan(`0.${index}`)),
      ),
      OPTIONS,
    );
    expect(planNeighbour(many, '0.2', 'next')).toBe('0+more');
  });
});
