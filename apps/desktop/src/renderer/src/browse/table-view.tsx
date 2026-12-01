// SPDX-License-Identifier: GPL-3.0-or-later

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { fieldOf, type BsonValue, type EJsonMode } from '@kwerro/core';
import type { Sort } from '@kwerro/shared';
import { ContextMenu, cn, isContextMenuKey, openContextMenu, type MenuItem } from '@kwerro/ui';
import { formatCount } from '../format';
import { copyMenu, menuGroups } from './copy-menu';
import { t } from '../i18n';
import { tableColumns } from './document-rows';
import { gridMove, type GridCell } from './grid-keys';
import { ValueText } from './value-display';
import { useRememberedScroll } from './view-memory';
import type { RowSelection } from './row-selection';
import { SelectBox } from './select-box';

const ROW_HEIGHT = 28;
const HEADER_HEIGHT = 32;
const NUMBER_WIDTH = 64;
/** The number column with a tick box in it. */
const SELECT_NUMBER_WIDTH = 84;
const COLUMN_WIDTH = 200;

/** In-place editing of top-level values; each call names the document's position and the field. */
export interface TableEditing {
  /** The context menu of a row, for the field of the cell it opened on (none: the row number). */
  actions: (index: number, field?: string) => MenuItem[];
  /** The editor shown in a cell while it is edited. */
  editorFor: (index: number, field: string) => ReactNode;
  /** A double-click on a cell. */
  edit: (index: number, field: string) => void;
  isChanged: (index: number, field: string) => boolean;
  isEdited: (index: number) => boolean;
}

const cellKey = ({ row, col }: GridCell) => `${row}:${col}`;

/** What takes focus for a cell: the sort button of a header, else the cell itself. */
function focusTarget(cell: HTMLElement): HTMLElement {
  return cell.querySelector<HTMLElement>('button') ?? cell;
}

/** The focus ring of a grid's cells, drawn inside them so neighbours do not cover it. */
const cellFocus =
  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus';

/**
 * Documents as rows and their top-level fields as columns, virtualized in
 * both directions so wide and long pages stay fast. Nested values show as a
 * summary. Clicking a header sorts by that field; Shift-click adds it to the
 * current sort.
 *
 * A WAI-ARIA grid: one cell is in the Tab order, and the arrow keys, Home,
 * End (with Ctrl for the corners) and Page Up and Down move it. Enter or F2
 * edits a value, Shift+F10 or the Menu key opens the row's menu, and Enter on
 * a header sorts.
 */
export function TableView({
  documents,
  firstNumber,
  sort,
  onSort,
  editing,
  selection,
  jsonMode = 'relaxed',
  hiddenColumns,
  memoryKey = documents,
}: {
  /** Tick boxes in the number column, to act on several documents; absent for none. */
  selection?: RowSelection;
  /**
   * The fetched page this view shows, which keeps its scroll (and the tree's expanded rows)
   * across a switch of view. Staged edits change `documents` but not this. Default: `documents`.
   */
  memoryKey?: object;

  documents: BsonValue[];
  firstNumber: number;
  sort: Sort;
  /** Top-level fields not shown as columns, chosen in the Columns menu. */
  hiddenColumns?: readonly string[];
  /** How Copy value as JSON and Copy document write Extended JSON. */
  jsonMode?: EJsonMode;
  /** Absent where results cannot be sorted by a header click: headers are then plain text. */
  onSort?: (field: string, additive: boolean) => void;
  /** Absent when nothing can be changed here. */
  editing?: TableEditing;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrolled = useRememberedScroll(scrollRef, memoryKey, 'table');
  const numberWidth = selection ? SELECT_NUMBER_WIDTH : NUMBER_WIDTH;
  const columns = useMemo(
    () => tableColumns(documents).filter((field) => !hiddenColumns?.includes(field)),
    [documents, hiddenColumns],
  );
  /** The cell a context menu opened on: by the mouse, or the focused cell for the keyboard. */
  const [menuCell, setMenuCell] = useState<{ row: number; field?: string } | null>(null);
  const onContextMenu = (event: MouseEvent<HTMLElement>, row: number): void => {
    const cell =
      (event.target as HTMLElement).closest<HTMLElement>('[data-cell]') ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement.closest<HTMLElement>('[data-cell]')
        : null);
    const col = Number(cell?.dataset['cell']?.split(':')[1] ?? 0);
    const field = col > 0 ? columns[col - 1] : undefined;
    setMenuCell(field === undefined ? { row } : { row, field });
  };

  // The virtualizer hands out fresh functions on every render by design; the compiler skips this hook.
  // eslint-disable-next-line react-hooks/incompatible-library
  const rowVirtualizer = useVirtualizer({
    count: documents.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
    initialOffset: scrolled.top,
  });
  const columnVirtualizer = useVirtualizer({
    horizontal: true,
    count: columns.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => COLUMN_WIDTH,
    overscan: 3,
    initialOffset: scrolled.left,
  });
  const width = numberWidth + columnVirtualizer.getTotalSize();
  const visibleColumns = columnVirtualizer.getVirtualItems();
  const visibleRows = rowVirtualizer.getVirtualItems();

  const rows = documents.length + 1;
  const cols = columns.length + 1;
  const [chosen, setActive] = useState<GridCell>({ row: 1, col: 1 });
  const active = {
    row: Math.min(chosen.row, rows - 1),
    col: Math.min(chosen.col, cols - 1),
  };
  /** Focus goes to the active cell once it is drawn (after a move or a scroll). */
  const focusPending = useRef(false);
  /** The pending focus must not scroll: the grid took focus where the user had scrolled to. */
  const focusInPlace = useRef(false);
  const editorWasShown = useRef(false);
  let editorShown = false;

  const rendered = (cell: GridCell) =>
    (cell.row === 0 || visibleRows.some((item) => item.index === cell.row - 1)) &&
    (cell.col === 0 || visibleColumns.some((item) => item.index === cell.col - 1));
  const activeRendered = rendered(active);

  const show = (cell: GridCell) => {
    setActive(cell);
    if (cell.row > 0) rowVirtualizer.scrollToIndex(cell.row - 1);
    if (cell.col > 0) columnVirtualizer.scrollToIndex(cell.col - 1);
    focusPending.current = true;
  };

  useEffect(() => {
    // An editor that closed gives focus back to its cell, not to the page.
    const closed = editorWasShown.current && !editorShown;
    editorWasShown.current = editorShown;
    const lost =
      document.activeElement === document.body ||
      (scrollRef.current?.contains(document.activeElement) ?? false);
    if (closed && lost) focusPending.current = true;
    if (!focusPending.current) return;
    const cell = scrollRef.current?.querySelector<HTMLElement>(`[data-cell="${cellKey(active)}"]`);
    if (!cell) return;
    focusPending.current = false;
    const inPlace = focusInPlace.current;
    focusInPlace.current = false;
    focusTarget(cell).focus(inPlace ? { preventScroll: true } : undefined);
  });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    // Keys typed in a cell's editor are the editor's.
    if (target.closest('input, textarea, select, [role="dialog"]')) return;
    const next = gridMove(event.key, active, {
      rows,
      cols,
      ctrl: event.ctrlKey || event.metaKey,
    });
    if (next) {
      event.preventDefault();
      show(next);
      return;
    }
    if (selection && event.key === ' ' && active.col === 0) {
      // Space on a number ticks the document (or, on the header, every document).
      event.preventDefault();
      if (active.row === 0) selection.toggleAll();
      else selection.toggle(active.row - 1, event.shiftKey);
      return;
    }
    const field = columns[active.col - 1];
    const document = documents[active.row - 1];
    if (active.row === 0 || !document) return;
    if (isContextMenuKey(event)) {
      const row = target.closest<HTMLElement>('[role="row"]');
      if (row) {
        event.preventDefault();
        openContextMenu(row);
      }
    } else if ((event.key === 'Enter' || event.key === 'F2') && field !== undefined) {
      if (editing && fieldOf(document, field)) {
        event.preventDefault();
        editing.edit(active.row - 1, field);
      }
    }
  };

  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    // The grid itself took focus: a click on empty space, or Tab while the active cell is
    // scrolled away. Focus a cell where the user is, and never scroll back to the old one.
    if (event.target === event.currentTarget) {
      const grid = event.currentTarget;
      setActive(inView(grid, active) ? active : firstInView(grid));
      focusPending.current = true;
      focusInPlace.current = true;
      return;
    }
    const cell = (event.target as HTMLElement).closest<HTMLElement>('[data-cell]');
    const [row, col] = (cell?.dataset['cell'] ?? '').split(':').map(Number);
    if (row === undefined || col === undefined || Number.isNaN(row) || Number.isNaN(col)) return;
    if (row !== active.row || col !== active.col) setActive({ row, col });
  };
  /** Whether a cell shows at least in part, below the sticky header and right of the numbers. */
  const inView = (grid: HTMLElement, cell: GridCell): boolean => {
    const element = grid.querySelector<HTMLElement>(`[data-cell="${cellKey(cell)}"]`);
    if (!element) return false;
    const box = grid.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    const top = box.top + (cell.row > 0 ? HEADER_HEIGHT : 0);
    const left = box.left + (cell.col > 0 ? numberWidth : 0);
    return rect.bottom > top && rect.top < box.bottom && rect.right > left && rect.left < box.right;
  };
  /** The top-left cell in view, from the scroll position (rows and columns have fixed sizes). */
  const firstInView = (grid: HTMLElement): GridCell => ({
    row: Math.min(rows - 1, Math.ceil(grid.scrollTop / ROW_HEIGHT) + 1),
    col: Math.min(cols - 1, Math.ceil(grid.scrollLeft / COLUMN_WIDTH) + 1),
  });
  const tabIndexOf = (cell: GridCell) =>
    cell.row === active.row && cell.col === active.col ? 0 : -1;

  return (
    <div
      ref={scrollRef}
      role="grid"
      aria-label={t('table.label')}
      aria-rowcount={rows}
      aria-colcount={cols}
      aria-readonly={editing ? undefined : true}
      aria-multiselectable={selection ? true : undefined}
      // In the Tab order only while the active cell is scrolled out of view.
      tabIndex={activeRendered ? -1 : 0}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      className="h-full overflow-auto bg-surface text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
      data-testid="table-view"
    >
      <div
        role="presentation"
        style={{ width, height: HEADER_HEIGHT + rowVirtualizer.getTotalSize() }}
      >
        <div
          role="row"
          aria-rowindex={1}
          className="sticky top-0 z-10 flex border-b border-border bg-sidebar"
          style={{ width, height: HEADER_HEIGHT }}
        >
          <div
            role="columnheader"
            aria-colindex={1}
            data-cell="0:0"
            tabIndex={tabIndexOf({ row: 0, col: 0 })}
            className={cn(
              'sticky left-0 z-10 flex shrink-0 items-center bg-sidebar px-2 text-muted',
              cellFocus,
            )}
            style={{ width: numberWidth }}
          >
            {selection && (
              <SelectBox
                checked={selection.state === 'all'}
                mixed={selection.state === 'some'}
                label={t('select.all')}
                onToggle={() => selection.toggleAll()}
                className="mr-2"
              />
            )}
            #
          </div>
          <div role="presentation" className="relative flex-1">
            {visibleColumns.map((item) => {
              const field = columns[item.index];
              if (field === undefined) return null;
              return (
                <ColumnHeader
                  key={field}
                  field={field}
                  colIndex={item.index + 2}
                  tabIndex={tabIndexOf({ row: 0, col: item.index + 1 })}
                  sort={sort}
                  left={item.start}
                  width={item.size}
                  {...(onSort && { onSort })}
                />
              );
            })}
          </div>
        </div>
        <div role="rowgroup" className="relative" style={{ height: rowVirtualizer.getTotalSize() }}>
          {visibleRows.map((row) => {
            const document = documents[row.index];
            if (!document) return null;
            const element = (
              <div
                key={row.key}
                role="row"
                aria-rowindex={row.index + 2}
                {...(selection && { 'aria-selected': selection.isSelected(row.index) })}
                onContextMenu={(event) => onContextMenu(event, row.index)}
                className={cn(
                  'absolute top-0 left-0 flex border-b border-border/60 hover:bg-hover',
                  selection?.isSelected(row.index) && 'bg-primary-soft',
                )}
                style={{ width, height: ROW_HEIGHT, transform: `translateY(${row.start}px)` }}
              >
                <div
                  role="rowheader"
                  aria-colindex={1}
                  data-cell={`${row.index + 1}:0`}
                  tabIndex={tabIndexOf({ row: row.index + 1, col: 0 })}
                  className={cn(
                    'sticky left-0 z-[1] flex shrink-0 items-center bg-surface px-2 text-muted tabular-nums',
                    cellFocus,
                  )}
                  style={{ width: numberWidth }}
                >
                  {selection && (
                    <SelectBox
                      checked={selection.isSelected(row.index)}
                      label={t('select.document', {
                        number: formatCount(firstNumber + row.index),
                      })}
                      onToggle={(range) => selection.toggle(row.index, range)}
                      className="mr-2"
                    />
                  )}
                  {formatCount(firstNumber + row.index)}
                  {editing?.isEdited(row.index) && (
                    <span className="ml-1 text-warning" title={t('edit.inline.edited')}>
                      •<span className="sr-only">{t('edit.inline.edited')}</span>
                    </span>
                  )}
                </div>
                <div role="presentation" className="relative flex-1">
                  {visibleColumns.map((column) => {
                    const field = columns[column.index];
                    const value = field === undefined ? undefined : fieldOf(document, field);
                    const editor =
                      field === undefined ? null : editing?.editorFor(row.index, field);
                    const changed =
                      field !== undefined && (editing?.isChanged(row.index, field) ?? false);
                    if (editor != null) editorShown = true;
                    return (
                      <div
                        key={column.key}
                        role="gridcell"
                        aria-colindex={column.index + 2}
                        data-cell={`${row.index + 1}:${column.index + 1}`}
                        tabIndex={tabIndexOf({ row: row.index + 1, col: column.index + 1 })}
                        onDoubleClick={() => {
                          if (field !== undefined && value) editing?.edit(row.index, field);
                        }}
                        className={cn(
                          'absolute top-0 flex h-full items-center border-r border-border/60 px-2 font-mono',
                          cellFocus,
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
            const field = menuCell?.row === row.index ? menuCell.field : undefined;
            const place =
              field !== undefined && fieldOf(document, field) !== undefined ? field : undefined;
            const items = menuGroups(
              copyMenu(document, place === undefined ? [] : [place], jsonMode),
              editing?.actions(row.index, place) ?? [],
            );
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
  tabIndex,
  sort,
  left,
  width,
  onSort,
}: {
  field: string;
  colIndex: number;
  /** The grid's roving Tab stop: 0 for the active cell. */
  tabIndex: number;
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
        data-cell={`0:${colIndex - 1}`}
        tabIndex={tabIndex}
        className={cn(
          'absolute top-0 flex h-full items-center border-r border-border px-2 font-semibold',
          cellFocus,
        )}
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
      data-cell={`0:${colIndex - 1}`}
      className="absolute top-0 flex h-full border-r border-border"
      style={{ left, width }}
    >
      <button
        type="button"
        tabIndex={tabIndex}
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
