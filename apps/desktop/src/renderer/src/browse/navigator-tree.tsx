// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { StoredConnection } from '@burrowly/shared';
import { cn } from '@burrowly/ui';
import { colorSwatches } from '../connections/colors';
import { statusMessages } from '../connections/connection-text';
import { StatusDot } from '../connections/status-indicator';
import { useConnectionsUi } from '../connections/store';
import { formatBytes } from '../format';
import { t } from '../i18n';
import { isExpandable, type TreeRow } from './sidebar-tree';
import { collectionKey, useBrowseUi } from './store';
import { useTreeRows } from './use-tree-rows';

const ROW_HEIGHT = 28;
const INDENT_PX = 14;

function isExpanded(row: TreeRow): boolean {
  return 'expanded' in row && row.expanded;
}

function connect(id: string): void {
  // Failures show as the connection's state; the details view explains them.
  void window.burrowly.connections.connect({ id }).catch(() => undefined);
}

/**
 * The sidebar tree: folders, connections, databases and collections, as one
 * virtualized list of rows. Follows the WAI-ARIA tree pattern: one row is in
 * the tab order, and arrow keys move, expand and collapse.
 */
export function NavigatorTree({
  connections,
  labelledBy,
}: {
  connections: StoredConnection[];
  labelledBy: string;
}) {
  const rows = useTreeRows(connections);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);

  const toggleFolder = useConnectionsUi((ui) => ui.toggleFolder);
  const select = useConnectionsUi((ui) => ui.select);
  const selectedId = useConnectionsUi((ui) => ui.selectedId);
  const setExpanded = useBrowseUi((ui) => ui.setExpanded);
  const openTab = useBrowseUi((ui) => ui.openTab);
  const activeTabId = useBrowseUi((ui) => ui.activeTabId);

  // The virtualizer hands out fresh functions on every render by design; the compiler skips this hook.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 12,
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

  const setRowExpanded = (row: TreeRow, expand: boolean): void => {
    if (row.kind === 'folder') {
      if (expand !== row.expanded) toggleFolder(row.folder.path);
    } else if (row.kind === 'connection') {
      setExpanded(row.key, expand);
      if (expand && (row.status === 'disconnected' || row.status === 'error')) {
        // Show the details too, which explain a failure or ask for a password.
        select(row.connection.profile.id);
        connect(row.connection.profile.id);
      }
    } else if (row.kind === 'database') {
      setExpanded(row.key, expand);
    }
  };

  const activate = (row: TreeRow): void => {
    if (row.kind === 'connection') select(row.connection.profile.id);
    else if (row.kind === 'collection') {
      openTab({
        connectionId: row.connectionId,
        database: row.database,
        collection: row.collection.name,
        type: row.collection.type,
      });
    } else if (isExpandable(row)) setRowExpanded(row, !isExpanded(row));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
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
        if (isExpandable(row) && !isExpanded(row)) setRowExpanded(row, true);
        else if (rows[index + 1]?.parentKey === row.key) moveFocus(index + 1);
        break;
      case 'ArrowLeft':
        if (isExpanded(row)) setRowExpanded(row, false);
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

  const isCurrent = (row: TreeRow): boolean =>
    row.kind === 'connection'
      ? row.connection.profile.id === selectedId
      : row.kind === 'collection' &&
        collectionKey(row.connectionId, row.database, row.collection.name) === activeTabId;

  return (
    <div
      ref={scrollRef}
      role="tree"
      aria-labelledby={labelledBy}
      onKeyDown={onKeyDown}
      className="min-h-0 flex-1 overflow-y-auto px-2 pb-4"
      data-testid="connection-list"
    >
      <div role="presentation" className="relative" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => {
          const row = rows[item.index];
          if (!row) return null;
          return (
            <TreeItem
              key={row.key}
              row={row}
              tabbable={row.key === tabbableKey}
              current={isCurrent(row)}
              style={{ height: item.size, transform: `translateY(${item.start}px)` }}
              onFocus={() => setFocusedKey(row.key)}
              onActivate={() => activate(row)}
              onToggle={() => setRowExpanded(row, !isExpanded(row))}
              onDoubleClick={() => {
                if (row.kind === 'connection') setRowExpanded(row, true);
              }}
            />
          );
        })}
      </div>
    </div>
  );
}

function TreeItem({
  row,
  tabbable,
  current,
  style,
  onFocus,
  onActivate,
  onToggle,
  onDoubleClick,
}: {
  row: TreeRow;
  tabbable: boolean;
  current: boolean;
  style: CSSProperties;
  onFocus: () => void;
  onActivate: () => void;
  onToggle: () => void;
  onDoubleClick: () => void;
}) {
  const expandable = isExpandable(row);
  const notice = row.kind === 'notice';
  return (
    <div
      role="treeitem"
      data-key={row.key}
      tabIndex={tabbable ? 0 : -1}
      aria-level={row.depth + 1}
      aria-posinset={row.position}
      aria-setsize={row.setSize}
      aria-expanded={expandable ? isExpanded(row) : undefined}
      aria-current={current ? 'true' : undefined}
      aria-disabled={notice ? true : undefined}
      onFocus={onFocus}
      onClick={notice ? undefined : onActivate}
      onDoubleClick={onDoubleClick}
      style={{ ...style, paddingLeft: 4 + row.depth * INDENT_PX }}
      className={cn(
        'absolute top-0 left-0 flex w-full items-center gap-1.5 rounded pr-2 text-left text-sm select-none',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
        !notice && 'cursor-default hover:bg-hover',
        current && 'bg-hover font-semibold',
      )}
    >
      <span
        aria-hidden
        onClick={(event) => {
          event.stopPropagation();
          onToggle();
        }}
        className={cn(
          'inline-flex w-3.5 shrink-0 justify-center text-[10px] text-muted transition-transform',
          !expandable && 'invisible',
          isExpanded(row) && 'rotate-90',
        )}
      >
        ▶
      </span>
      <RowContent row={row} />
    </div>
  );
}

function RowContent({ row }: { row: TreeRow }) {
  switch (row.kind) {
    case 'folder':
      return <span className="truncate font-medium text-muted">{row.folder.name}</span>;
    case 'connection': {
      const { profile } = row.connection;
      return (
        <>
          <span
            aria-hidden
            className={cn('size-2.5 shrink-0 rounded-sm', colorSwatches[profile.color])}
          />
          <span className="min-w-0 flex-1 truncate">{profile.name}</span>
          {profile.readOnly && (
            <span className="text-[10px] text-muted uppercase">{t('sidebar.readOnly')}</span>
          )}
          <StatusDot status={row.status} />
          <span className="sr-only">{t(statusMessages[row.status])}</span>
        </>
      );
    }
    case 'database': {
      const { name, sizeOnDisk, empty } = row.database;
      return (
        <>
          <span className="min-w-0 flex-1 truncate">{name}</span>
          {sizeOnDisk !== undefined && !empty && (
            <span className="shrink-0 text-xs text-muted">{formatBytes(sizeOnDisk)}</span>
          )}
        </>
      );
    }
    case 'collection': {
      const { name, type } = row.collection;
      return (
        <>
          <span className={cn('min-w-0 flex-1 truncate', type === 'view' && 'italic')}>{name}</span>
          {type !== 'collection' && (
            <span className="shrink-0 text-[10px] text-muted uppercase">
              {t(type === 'view' ? 'tree.view' : 'tree.timeseries')}
            </span>
          )}
        </>
      );
    }
    case 'notice':
      return (
        <span
          className={cn('truncate text-xs', row.notice === 'error' ? 'text-danger' : 'text-muted')}
        >
          {row.notice === 'connecting'
            ? t('status.connecting')
            : row.notice === 'loading'
              ? t('tree.loading')
              : row.notice === 'error'
                ? t('tree.loadFailed', { message: row.message ?? '' })
                : t(
                    row.parentKey?.startsWith('connection:')
                      ? 'tree.noDatabases'
                      : 'tree.noCollections',
                  )}
        </span>
      );
  }
}
