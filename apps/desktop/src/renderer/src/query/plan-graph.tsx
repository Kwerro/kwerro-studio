// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  layoutPlan,
  planNeighbour,
  type PlacedNode,
  type PlanMove,
  type PlanNode,
} from '@burrowly/core';
import { cn } from '@burrowly/ui';
import { formatCount } from '../format';
import { t } from '../i18n';

/*
 * A plan drawn as boxes, top down: the stage that answers at the top, the
 * stages it reads from below it. Boxes are HTML over an SVG layer of edges,
 * so text, focus and screen readers behave as everywhere else. The boxes form
 * one ARIA tree with a single tab stop: arrows move between stages (Up to the
 * stage a stage feeds, Down to its first input, Left and Right between
 * inputs), Home goes to the top, and Enter opens a folded "more" box.
 */

const MOVES: Partial<Record<string, PlanMove>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'previous',
  ArrowRight: 'next',
  Home: 'top',
};

const SIZE = { nodeWidth: 184, nodeHeight: 80, gapX: 16, gapY: 28, maxChildren: 12 };

export interface PlanGraphProps {
  root: PlanNode;
  label: string;
  selectedId: string | undefined;
  onSelect: (node: PlanNode) => void;
}

export function PlanGraph({ root, label, selectedId, onSelect }: PlanGraphProps) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const layout = useMemo(() => layoutPlan(root, { ...SIZE, expanded }), [root, expanded]);
  const byId = useMemo(() => new Map(layout.nodes.map((node) => [node.id, node])), [layout]);
  const childrenOf = useMemo(() => {
    const found = new Map<string, PlacedNode[]>();
    for (const node of layout.nodes) {
      if (node.parentId === undefined) continue;
      found.set(node.parentId, [...(found.get(node.parentId) ?? []), node]);
    }
    return found;
  }, [layout]);
  const boxes = useRef(new Map<string, HTMLDivElement>());
  const current = selectedId !== undefined && byId.has(selectedId) ? selectedId : root.id;

  const go = (id: string | undefined) => {
    if (id === undefined) return;
    const target = byId.get(id);
    if (!target) return;
    if (target.node) onSelect(target.node);
    boxes.current.get(id)?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>, placed: PlacedNode) => {
    const move = MOVES[event.key];
    if (move) {
      event.preventDefault();
      go(planNeighbour(layout, placed.id, move));
      return;
    }
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (placed.node === null && placed.parentId !== undefined) {
      const parentId = placed.parentId;
      setExpanded((before) => new Set(before).add(parentId));
      // The first input that was folded takes the focus once drawn.
      const next = `${parentId}.${SIZE.maxChildren}`;
      requestAnimationFrame(() => go(next));
    } else if (placed.node) onSelect(placed.node);
  };

  return (
    <div className="min-h-0 flex-1 overflow-auto p-3">
      <div
        role="tree"
        aria-label={label}
        className="relative"
        style={{ width: layout.width, height: layout.height }}
      >
        <svg
          aria-hidden
          className="absolute inset-0 text-border"
          width={layout.width}
          height={layout.height}
        >
          {layout.edges.map(({ from, to }) => {
            const parent = byId.get(from);
            const child = byId.get(to);
            if (!parent || !child) return null;
            const x1 = parent.x + SIZE.nodeWidth / 2;
            const y1 = parent.y + SIZE.nodeHeight;
            const x2 = child.x + SIZE.nodeWidth / 2;
            const y2 = child.y;
            const middle = (y1 + y2) / 2;
            return (
              <path
                key={`${from}>${to}`}
                d={`M ${x1} ${y1} C ${x1} ${middle}, ${x2} ${middle}, ${x2} ${y2}`}
                fill="none"
                stroke="currentColor"
                strokeWidth={1.5}
              />
            );
          })}
        </svg>
        {layout.nodes.map((placed) => {
          const siblings =
            placed.parentId !== undefined ? (childrenOf.get(placed.parentId) ?? []) : [placed];
          return (
            <div
              key={placed.id}
              ref={(element) => {
                if (element) boxes.current.set(placed.id, element);
                else boxes.current.delete(placed.id);
              }}
              role="treeitem"
              aria-level={placed.depth + 1}
              aria-setsize={siblings.length}
              aria-posinset={siblings.findIndex((node) => node.id === placed.id) + 1}
              aria-selected={placed.id === current}
              tabIndex={placed.id === current ? 0 : -1}
              onClick={() => go(placed.id)}
              onKeyDown={(event) => onKeyDown(event, placed)}
              className="absolute focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
              style={{
                left: placed.x,
                top: placed.y,
                width: SIZE.nodeWidth,
                height: SIZE.nodeHeight,
              }}
              data-testid="plan-node"
            >
              {placed.node ? (
                <StageBox node={placed.node} selected={placed.id === current} />
              ) : (
                <div className="flex h-full items-center justify-center rounded-md border border-dashed border-border bg-surface text-xs text-muted">
                  {t('explain.node.more', { count: String(placed.hidden ?? 0) })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function StageBox({ node, selected }: { node: PlanNode; selected: boolean }) {
  const hot = node.flags.includes('hot');
  const marked = node.flags.length > 0;
  const read = [
    node.keysExamined !== undefined &&
      t('explain.metric.keys', { count: formatCount(node.keysExamined) }),
    node.docsExamined !== undefined &&
      t('explain.metric.docs', { count: formatCount(node.docsExamined) }),
  ].filter(Boolean);
  const index = node.details.find((detail) => detail.label === 'index')?.value;
  return (
    <div
      className={cn(
        'flex h-full flex-col justify-between rounded-md border bg-surface px-2 py-1 text-xs shadow-sm',
        hot ? 'border-danger' : marked ? 'border-warning' : 'border-border',
        selected && 'ring-2 ring-primary',
        node.kind === 'shard' || node.kind === 'merge' ? 'bg-hover' : undefined,
      )}
    >
      <div className="flex items-baseline justify-between gap-1">
        <span
          className={cn(
            'truncate font-mono font-semibold',
            node.flags.includes('collectionScan') && 'text-warning',
          )}
          data-testid="plan-stage"
          title={node.name}
        >
          {node.kind === 'shard' ? t('explain.kind.shard', { name: node.name }) : node.name}
        </span>
        {node.flags.length > 0 && (
          <span className="shrink-0 text-[10px] text-warning">
            {node.flags.map((flag) => t(`explain.flag.${flag}`)).join(' · ')}
          </span>
        )}
      </div>
      <div className="truncate text-muted" title={index}>
        {index ?? (node.kind === 'pipeline' ? t('explain.kind.pipeline') : ' ')}
      </div>
      <div className="truncate tabular-nums">
        {node.nReturned !== undefined
          ? t('explain.metric.returned', { count: formatCount(node.nReturned) })
          : ' '}
        {node.timeMs !== undefined && (
          <span className="text-muted">
            {' · '}
            {t('explain.metric.ms', { count: formatCount(node.timeMs) })}
          </span>
        )}
      </div>
      <div className="truncate text-muted tabular-nums">{read.join(' · ') || ' '}</div>
    </div>
  );
}
