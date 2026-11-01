// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo, useRef, type MouseEvent, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { fieldOf, type BsonValue } from '@burrowly/core';
import type { Sort } from '@burrowly/shared';
import { ContextMenu, cn, type MenuItem } from '@burrowly/ui';
import { formatCount } from '../format';
import { t } from '../i18n';
import { tableColumns } from './document-rows';
import { ValueText } from './value-display';

const ROW_HEIGHT = 28;
const HEADER_HEIGHT = 32;
const NUMBER_WIDTH = 64;
const COLUMN_WIDTH = 200;

/**
 * Documents as rows and their top-level fields as columns, virtualized in
 * both directions so wide and long pages stay fast. Nested values show as a
 * summary. Clicking a header sorts by that field; Shift-click adds it to the
 * current sort.
 */
/** In-place editing of top-level values; each call names the document's position and the field. */
export interface TableEditing {
  /** The context menu of a row; empty for none. */
  actions: (index: number) => MenuItem[];
  /** The editor shown in a cell while it is edited. */
  editorFor: (index: number, field: string) => ReactNode;
  /** A double-click on a cell. */
  edit: (index: number, field: string) => void;
  isChanged: (index: number, field: string) => boolean;
  isEdited: (index: number) => boolean;
}

export function TableView({
  documents,
  firstNumber,
  sort,
  onSort,
  editing,
}: {
  documents: BsonValue[];
  firstNumber: number;
  sort: Sort;
  /** Absent where results cannot be sorted by a header click: headers are then plain text. */
  onSort?: (field: string, additive: boolean) => void;
  /** Absent when nothing can be changed here. */
  editing?: TableEditing;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const columns = useMemo(() => tableColumns(documents), [documents]);

  // The virtualizer hands out fresh functions on every render by design; the compiler skips this hook.
  // eslint-disable-next-line react-hooks/incompatible-library
  const rowVirtualizer = useVirtualizer({
    count: documents.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  });
  const columnVirtualizer = useVirtualizer({
    horizontal: true,
    count: columns.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => COLUMN_WIDTH,
    overscan: 3,
  });
  const width = NUMBER_WIDTH + columnVirtualizer.getTotalSize();
  const visibleColumns = columnVirtualizer.getVirtualItems();

  return (
    <div
      ref={scrollRef}
      role="table"
      aria-label={t('table.label')}
      aria-rowcount={documents.length + 1}
      aria-colcount={columns.length + 1}
      // Scrollable with the keyboard.
      tabIndex={0}
      className="h-full overflow-auto bg-surface text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
      data-testid="table-view"
    >
      <div style={{ width, height: HEADER_HEIGHT + rowVirtualizer.getTotalSize() }}>
        <div
          role="row"
          aria-rowindex={1}
          className="sticky top-0 z-10 flex border-b border-border bg-sidebar"
          style={{ width, height: HEADER_HEIGHT }}
        >
          <div
            role="columnheader"
            aria-colindex={1}
            className="sticky left-0 z-10 flex shrink-0 items-center bg-sidebar px-2 text-muted"
            style={{ width: NUMBER_WIDTH }}
          >
            #
          </div>
          <div className="relative flex-1">
            {visibleColumns.map((item) => {
              const field = columns[item.index];
              if (field === undefined) return null;
              return (
                <ColumnHeader
                  key={field}
                  field={field}
                  colIndex={item.index + 2}
                  sort={sort}
                  left={item.start}
                  width={item.size}
                  {...(onSort && { onSort })}
                />
              );
            })}
          </div>
        </div>
        <div className="relative" style={{ height: rowVirtualizer.getTotalSize() }}>
          {rowVirtualizer.getVirtualItems().map((row) => {
            const document = documents[row.index];
            if (!document) return null;
            const element = (
              <div
                key={row.key}
                role="row"
                aria-rowindex={row.index + 2}
                className="absolute top-0 left-0 flex border-b border-border/60 hover:bg-hover"
                style={{ width, height: ROW_HEIGHT, transform: `translateY(${row.start}px)` }}
              >
                <div
                  role="cell"
                  aria-colindex={1}
                  className="sticky left-0 z-[1] flex shrink-0 items-center bg-surface px-2 text-muted tabular-nums"
                  style={{ width: NUMBER_WIDTH }}
                >
                  {formatCount(firstNumber + row.index)}
                  {editing?.isEdited(row.index) && (
                    <span className="ml-1 text-warning" title={t('edit.inline.edited')}>
                      •<span className="sr-only">{t('edit.inline.edited')}</span>
                    </span>
                  )}
                </div>
                <div className="relative flex-1">
                  {visibleColumns.map((column) => {
                    const field = columns[column.index];
                    const value = field === undefined ? undefined : fieldOf(document, field);
                    const editor =
                      field === undefined ? null : editing?.editorFor(row.index, field);
                    const changed =
                      field !== undefined && (editing?.isChanged(row.index, field) ?? false);
                    return (
                      <div
                        key={column.key}
                        role="cell"
                        aria-colindex={column.index + 2}
                        onDoubleClick={() => {
                          if (field !== undefined && value) editing?.edit(row.index, field);
                        }}
                        className={cn(
                          'absolute top-0 flex h-full items-center border-r border-border/60 px-2 font-mono',
                          changed && 'bg-warning-soft',
                          editor != null && 'z-10 overflow-visible',
                        )}
                        style={{
                          left: column.start,
                          width: editor != null ? Math.max(column.size, 320) : column.size,
                        }}
                      >
                        {editor != null ? editor : value && <ValueText value={value} />}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
            const items = editing?.actions(row.index) ?? [];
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

function ColumnHeader({
  field,
  colIndex,
  sort,
  left,
  width,
  onSort,
}: {
  field: string;
  colIndex: number;
  sort: Sort;
  left: number;
  width: number;
  onSort?: (field: string, additive: boolean) => void;
}) {
  const position = sort.findIndex(([name]) => name === field);
  const direction = sort[position]?.[1];
  const ariaSort =
    position === 0
      ? direction === 1
        ? 'ascending'
        : 'descending'
      : position > 0
        ? 'other'
        : 'none';
  if (!onSort) {
    return (
      <div
        role="columnheader"
        aria-colindex={colIndex}
        className="absolute top-0 flex h-full items-center border-r border-border px-2 font-semibold"
        style={{ left, width }}
      >
        <span className="truncate">{field}</span>
      </div>
    );
  }
  return (
    <div
      role="columnheader"
      aria-colindex={colIndex}
      aria-sort={ariaSort}
      className="absolute top-0 flex h-full border-r border-border"
      style={{ left, width }}
    >
      <button
        type="button"
        title={t('table.sortHint')}
        onClick={(event: MouseEvent) => onSort(field, event.shiftKey)}
        className={cn(
          'flex min-w-0 flex-1 items-center gap-1 px-2 text-left font-semibold hover:bg-hover',
          'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
        )}
      >
        <span className="truncate">{field}</span>
        {direction !== undefined && (
          <span className="shrink-0 text-primary">
            {direction === 1 ? '↑' : '↓'}
            {sort.length > 1 && <sup>{position + 1}</sup>}
          </span>
        )}
      </button>
    </div>
  );
}
