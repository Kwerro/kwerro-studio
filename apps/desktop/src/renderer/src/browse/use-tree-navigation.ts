// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

export interface NavigableRow {
  key: string;
  parentKey: string | null;
}

export interface TreeNavigationOptions<Row extends NavigableRow> {
  rows: Row[];
  rowHeight: number;
  scrollRef: RefObject<HTMLElement | null>;
  /** Where the list starts scrolled to, such as where it was left before a switch of view. */
  initialOffset?: number;
  isExpandable: (row: Row) => boolean;
  isExpanded: (row: Row) => boolean;
  setExpanded: (row: Row, expanded: boolean) => void;
  /** Enter or Space on a row. */
  activate: (row: Row) => void;
}

/**
 * A virtualized list of rows that behaves as a WAI-ARIA tree: one row is in
 * the tab order, ↑/↓/Home/End move, → expands or enters, ← collapses or
 * goes to the parent, Enter and Space activate. Focus follows the keyboard
 * even onto rows the virtualizer has not rendered yet.
 */
export function useTreeNavigation<Row extends NavigableRow>({
  rows,
  rowHeight,
  scrollRef,
  initialOffset = 0,
  isExpandable,
  isExpanded,
  setExpanded,
  activate,
}: TreeNavigationOptions<Row>) {
  const pendingFocus = useRef<string | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);

  // The virtualizer hands out fresh functions on every render by design; the compiler skips this hook.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 12,
    initialOffset,
  });

  const tabbableKey = rows.some((row) => row.key === focusedKey) ? focusedKey : rows[0]?.key;

  // Focus a row once the virtualizer has scrolled it into the DOM.
  useEffect(() => {
    const key = pendingFocus.current;
    if (!key) return;
    const element = scrollRef.current?.querySelector<HTMLElement>(
      `[data-key="${CSS.escape(key)}"]`,
    );
    if (element) {
      pendingFocus.current = null;
      element.focus();
    }
  });

  const moveFocus = (index: number): void => {
    const row = rows[index];
    if (!row) return;
    pendingFocus.current = row.key;
    setFocusedKey(row.key);
    virtualizer.scrollToIndex(index);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    // A row's context menu is in a portal, but its keys still bubble here through React.
    if (!event.currentTarget.contains(event.target as Node)) return;
    const index = rows.findIndex((row) => row.key === tabbableKey);
    const row = rows[index];
    if (!row) return;
    switch (event.key) {
      case 'ArrowDown':
        moveFocus(Math.min(rows.length - 1, index + 1));
        break;
      case 'ArrowUp':
        moveFocus(Math.max(0, index - 1));
        break;
      case 'Home':
        moveFocus(0);
        break;
      case 'End':
        moveFocus(rows.length - 1);
        break;
      case 'ArrowRight':
        if (isExpandable(row) && !isExpanded(row)) setExpanded(row, true);
        else if (rows[index + 1]?.parentKey === row.key) moveFocus(index + 1);
        break;
      case 'ArrowLeft':
        if (isExpandable(row) && isExpanded(row)) setExpanded(row, false);
        else if (row.parentKey) moveFocus(rows.findIndex((r) => r.key === row.parentKey));
        break;
      case 'Enter':
      case ' ':
        activate(row);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  return { virtualizer, tabbableKey, onKeyDown, setFocusedKey };
}
