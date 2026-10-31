// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useRef, useState } from 'react';
import type { BsonValue } from '@burrowly/core';
import { ContextMenu, cn, isContextMenuKey, openContextMenu, type MenuItem } from '@burrowly/ui';
import { formatCount } from '../format';
import { t } from '../i18n';
import { documentIndexOf, flattenDocuments, type ValueRow } from './document-rows';
import { useTreeNavigation } from './use-tree-navigation';
import { ValueText } from './value-display';
import { typeLabel } from './value-text';

const ROW_HEIGHT = 26;
const INDENT_PX = 16;

const isExpandable = (row: ValueRow): boolean => row.expandable;
const isExpanded = (row: ValueRow): boolean => row.expanded;

function Label({ row }: { row: ValueRow }) {
  const { label } = row;
  if (label.kind === 'document') {
    return (
      <span className="font-sans text-muted">
        {t('json.document', { number: formatCount(label.number) })}
      </span>
    );
  }
  if (label.kind === 'index') return <span className="text-muted">[{label.index}]</span>;
  return <span className="text-primary">{label.name}</span>;
}

/**
 * Documents as an expandable tree with key, value and type columns. Each
 * page starts with documents open one level; the tab remounts this view for
 * a new page, so expansion never carries over to other documents.
 */
export function DocumentTreeView({
  documents,
  firstNumber,
  actionsFor,
}: {
  documents: BsonValue[];
  firstNumber: number;
  /** The context menu of every row of the document at this position on the page. */
  actionsFor?: (index: number) => MenuItem[];
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [toggled, setToggled] = useState<ReadonlySet<string>>(() => new Set());
  const rows = useMemo(
    () => flattenDocuments(documents, firstNumber, toggled),
    [documents, firstNumber, toggled],
  );

  const setExpanded = (row: ValueRow, expand: boolean): void => {
    if (!row.expandable || row.expanded === expand) return;
    setToggled((current) => {
      const next = new Set(current);
      if (next.has(row.key)) next.delete(row.key);
      else next.add(row.key);
      return next;
    });
  };
  const toggle = (row: ValueRow) => setExpanded(row, !row.expanded);

  const { virtualizer, tabbableKey, onKeyDown, setFocusedKey } = useTreeNavigation({
    rows,
    rowHeight: ROW_HEIGHT,
    scrollRef,
    isExpandable,
    isExpanded,
    setExpanded,
    activate: toggle,
  });

  return (
    <div className="flex h-full flex-col bg-surface font-mono text-xs">
      <div
        aria-hidden
        className="grid shrink-0 grid-cols-[minmax(12rem,2fr)_3fr_7rem] gap-3 border-b border-border px-4 py-1.5 font-sans text-[11px] font-semibold tracking-wide text-muted uppercase"
      >
        <span>{t('tree.key')}</span>
        <span>{t('tree.value')}</span>
        <span>{t('tree.type')}</span>
      </div>
      <div
        ref={scrollRef}
        role="tree"
        aria-label={t('tree.label')}
        onKeyDown={(event) => {
          const row = event.target as HTMLElement;
          if (actionsFor && isContextMenuKey(event) && row.getAttribute('role') === 'treeitem') {
            event.preventDefault();
            openContextMenu(row);
            return;
          }
          onKeyDown(event);
        }}
        className="min-h-0 flex-1 overflow-auto"
        data-testid="tree-view"
      >
        <div
          role="presentation"
          className="relative"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index];
            if (!row) return null;
            const element = (
              <div
                key={row.key}
                role="treeitem"
                data-key={row.key}
                tabIndex={row.key === tabbableKey ? 0 : -1}
                aria-level={row.depth + 1}
                aria-posinset={row.position}
                aria-setsize={row.setSize}
                aria-expanded={row.expandable ? row.expanded : undefined}
                onFocus={() => setFocusedKey(row.key)}
                onClick={() => toggle(row)}
                style={{ height: item.size, transform: `translateY(${item.start}px)` }}
                className={cn(
                  'absolute top-0 left-0 grid w-full grid-cols-[minmax(12rem,2fr)_3fr_7rem] items-center gap-3 px-4',
                  'cursor-default hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
                  row.depth === 0 && 'border-t border-border',
                )}
              >
                <span
                  className="flex min-w-0 items-center gap-1"
                  style={{ paddingLeft: row.depth * INDENT_PX }}
                >
                  <span
                    aria-hidden
                    className={cn(
                      'inline-flex w-3 shrink-0 justify-center text-[9px] text-muted transition-transform',
                      !row.expandable && 'invisible',
                      row.expanded && 'rotate-90',
                    )}
                  >
                    ▶
                  </span>
                  <span className="truncate">
                    <Label row={row} />
                  </span>
                </span>
                <ValueText value={row.value} />
                <span className="truncate font-sans text-muted">{typeLabel(row.value)}</span>
              </div>
            );
            const items = actionsFor?.(documentIndexOf(row.key)) ?? [];
            return items.length === 0 ? (
              element
            ) : (
              <ContextMenu key={row.key} items={items}>
                {element}
              </ContextMenu>
            );
          })}
        </div>
      </div>
    </div>
  );
}
