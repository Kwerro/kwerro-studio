// SPDX-License-Identifier: GPL-3.0-or-later

import { useCompareUi } from '../compare/compare-store';
import { useRef, useState, type CSSProperties } from 'react';
import {
  SYSTEM_COLLECTION_PREFIX,
  SYSTEM_DATABASES,
  type StoredConnection,
} from '@burrowly/shared';
import { ContextMenu, cn, isContextMenuKey, openContextMenu, type MenuItem } from '@burrowly/ui';
import { colorSwatches } from '../connections/colors';
import { statusMessages } from '../connections/connection-text';
import { StatusDot } from '../connections/status-indicator';
import { useConnectionsUi } from '../connections/store';
import { useDumpUi } from '../transfer/dump-store';
import { NewCollectionDialog } from '../transfer/new-collection-dialog';
import { useRestoreUi, type RestoreTarget } from '../transfer/restore-store';
import { formatBytes } from '../format';
import { t } from '../i18n';
import { useSettings } from '../settings/queries';
import { DEFAULT_SHELL_DATABASE, openShell } from '../shell/shell-store';
import { bucketOfEither } from './gridfs-buckets';
import { copyText, menuGroups } from './copy-menu';
import { isExpandable, type TreeRow } from './sidebar-tree';
import { collectionKey, tabCollectionKey, useBrowseUi } from './store';
import { useTreeNavigation } from './use-tree-navigation';
import { useTreeRows } from './use-tree-rows';

const ROW_HEIGHT = 28;
const INDENT_PX = 14;

const NONE_CLOSED: ReadonlySet<string> = new Set();

function isExpanded(row: TreeRow): boolean {
  return 'expanded' in row && row.expanded;
}

/** Offers a dump, unless Restore could never bring it back. */
function dumpItem(connectionId: string, database: string, collection: string | null): MenuItem {
  const off =
    SYSTEM_DATABASES.includes(database) || collection?.startsWith(SYSTEM_COLLECTION_PREFIX);
  return {
    label: t('dump.open'),
    disabled: off === true,
    ...(off && { hint: t('dump.off.system') }),
    onSelect: () => {
      useRestoreUi.getState().close();
      useDumpUi.getState().open({ connectionId, database, collection });
    },
  };
}

/** Offers a restore, unless the connection is read-only or the target is a system one. */
function restoreItem(target: RestoreTarget, readOnly: boolean): MenuItem {
  const { database, collection } = target;
  const system =
    (database !== null && SYSTEM_DATABASES.includes(database)) ||
    collection?.startsWith(SYSTEM_COLLECTION_PREFIX) === true;
  const hint = readOnly ? t('edit.off.readOnly') : system ? t('restore.off.system') : null;
  return {
    label: t('restore.open'),
    disabled: hint !== null,
    ...(hint !== null && { hint }),
    onSelect: () => useRestoreUi.getState().open(target),
  };
}

/** Offers an import into a collection still to be named, unless nothing may be written there. */
function newCollectionItem(database: string, readOnly: boolean, onSelect: () => void): MenuItem {
  const hint = readOnly
    ? t('edit.off.readOnly')
    : SYSTEM_DATABASES.includes(database)
      ? t('import.newCollection.off.system')
      : null;
  return {
    label: t('import.newCollection.open'),
    disabled: hint !== null,
    ...(hint !== null && { hint }),
    onSelect,
  };
}

/** What Copy name puts on the clipboard: the name the row shows. */
function rowName(row: Exclude<TreeRow, { kind: 'notice' }>): string {
  switch (row.kind) {
    case 'folder':
      return row.folder.name;
    case 'connection':
      return row.connection.profile.name;
    case 'database':
      return row.database.name;
    case 'collection':
      return row.collection.name;
  }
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
  search = '',
}: {
  connections: StoredConnection[];
  labelledBy: string;
  /** Shows only databases and collections whose names hold this, ignoring case. */
  search?: string;
}) {
  // Rows closed during a search, which opens every way to a match; a new search starts open.
  const [closedIn, setClosedIn] = useState<{ search: string; keys: ReadonlySet<string> }>({
    search: '',
    keys: new Set(),
  });
  const searching = search.trim() !== '';
  const closed = closedIn.search === search ? closedIn.keys : NONE_CLOSED;
  const rows = useTreeRows(connections, search, closed);
  const scrollRef = useRef<HTMLDivElement>(null);
  const toggleFolder = useConnectionsUi((ui) => ui.toggleFolder);
  const select = useConnectionsUi((ui) => ui.select);
  const selectedId = useConnectionsUi((ui) => ui.selectedId);
  const setExpanded = useBrowseUi((ui) => ui.setExpanded);
  const openTab = useBrowseUi((ui) => ui.openTab);
  // How a click or Enter opens a collection (Settings); the menu offers the other way.
  const openMode = useSettings().collectionOpenMode;
  const openServerTab = useBrowseUi((ui) => ui.openServerTab);
  const activeCollection = useBrowseUi((ui) =>
    tabCollectionKey(ui.tabs.find((tab) => tab.id === ui.activeTabId)),
  );
  const [importInto, setImportInto] = useState<{ connectionId: string; database: string } | null>(
    null,
  );
  const isReadOnly = (connectionId: string) =>
    connections.some(({ profile }) => profile.id === connectionId && profile.readOnly);

  const setRowExpanded = (row: TreeRow, expand: boolean): void => {
    if (searching && isExpandable(row)) {
      const keys = new Set(closed);
      if (expand) keys.delete(row.key);
      else keys.add(row.key);
      setClosedIn({ search, keys });
      // Opened during a search: a database found by its name opens as it would without one.
      if (expand && (row.kind === 'database' || row.kind === 'connection')) {
        setExpanded(row.key, true);
      }
      return;
    }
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

  const target = (row: Extract<TreeRow, { kind: 'collection' }>) => ({
    connectionId: row.connectionId,
    database: row.database,
    collection: row.collection.name,
    type: row.collection.type,
  });

  const activate = (row: TreeRow): void => {
    if (row.kind === 'connection') select(row.connection.profile.id);
    else if (row.kind === 'collection') openTab(target(row), { mode: openMode });
    else if (isExpandable(row)) setRowExpanded(row, !isExpanded(row));
  };

  /**
   * Collections offer to open in Fields mode (as a click does), in Script
   * mode, or on their pipeline. Databases, and connected connections, offer
   * a shell.
   */
  const menuFor = (row: TreeRow): MenuItem[] | undefined => {
    if (row.kind === 'notice') return undefined;
    const items = actionsFor(row) ?? [];
    // Every named row can copy its name, after its own actions.
    return menuGroups(items, [
      { label: t('tree.copyName'), onSelect: () => void copyText(rowName(row)) },
    ]);
  };

  const actionsFor = (row: TreeRow): MenuItem[] | undefined => {
    if (row.kind === 'database') {
      return [
        {
          label: t('tree.openShell'),
          onSelect: () =>
            openShell({ connectionId: row.connectionId, database: row.database.name }),
        },
        {
          label: t('tree.server.users'),
          onSelect: () => openServerTab(row.connectionId, 'users', row.database.name),
        },
        newCollectionItem(row.database.name, isReadOnly(row.connectionId), () =>
          setImportInto({ connectionId: row.connectionId, database: row.database.name }),
        ),
        dumpItem(row.connectionId, row.database.name, null),
        restoreItem(
          { connectionId: row.connectionId, database: row.database.name, collection: null },
          isReadOnly(row.connectionId),
        ),
      ];
    }
    if (row.kind === 'connection') {
      const connected = row.status === 'connected' || row.status === 'reconnecting';
      return [
        {
          label: t('tree.openShell'),
          disabled: !connected,
          ...(!connected && { hint: t('shell.connectFirst') }),
          onSelect: () =>
            openShell({
              connectionId: row.connection.profile.id,
              database: DEFAULT_SHELL_DATABASE,
            }),
        },
        ...(['status', 'operations', 'users'] as const).map((section) => ({
          label: t(`tree.server.${section}`),
          disabled: !connected,
          ...(!connected && { hint: t('shell.connectFirst') }),
          onSelect: () => openServerTab(row.connection.profile.id, section),
        })),
        connected
          ? restoreItem(
              { connectionId: row.connection.profile.id, database: null, collection: null },
              row.connection.profile.readOnly,
            )
          : {
              label: t('restore.open'),
              disabled: true,
              hint: t('restore.connectFirst'),
              onSelect: () => undefined,
            },
      ];
    }
    return row.kind === 'collection'
      ? [
          { label: t('tree.open'), onSelect: () => openTab(target(row), { mode: openMode }) },
          openMode === 'script'
            ? {
                label: t('tree.openFields'),
                onSelect: () => openTab(target(row), { mode: 'fields' }),
              }
            : {
                label: t('tree.openScript'),
                onSelect: () => openTab(target(row), { mode: 'script' }),
              },
          {
            label: t('tree.openAggregation'),
            onSelect: () => openTab(target(row), { section: 'aggregation' }),
          },
          {
            label: t('tree.compare'),
            onSelect: () =>
              useCompareUi.getState().openSetup({
                connectionId: row.connectionId,
                database: row.database,
                collection: row.collection.name,
              }),
          },
          ...(bucketOfEither(row.collection.name) !== null
            ? [
                {
                  label: t('tree.openBucket'),
                  onSelect: () =>
                    openTab(
                      {
                        ...target(row),
                        collection: `${bucketOfEither(row.collection.name) ?? ''}.files`,
                        type: 'collection' as const,
                      },
                      { section: 'files' },
                    ),
                },
              ]
            : []),
          dumpItem(row.connectionId, row.database, row.collection.name),
          restoreItem(
            {
              connectionId: row.connectionId,
              database: row.database,
              collection: row.collection.name,
            },
            isReadOnly(row.connectionId),
          ),
        ]
      : undefined;
  };

  const { virtualizer, tabbableKey, onKeyDown, setFocusedKey } = useTreeNavigation({
    rows,
    rowHeight: ROW_HEIGHT,
    scrollRef,
    isExpandable,
    isExpanded,
    setExpanded: setRowExpanded,
    activate,
  });

  const isCurrent = (row: TreeRow): boolean =>
    row.kind === 'connection'
      ? row.connection.profile.id === selectedId
      : row.kind === 'collection' &&
        collectionKey(row.connectionId, row.database, row.collection.name) === activeCollection;

  return (
    <>
      {rows.length === 0 && search.trim() !== '' && (
        <p role="status" className="px-4 text-sm text-muted">
          {t('sidebar.noMatch')}
        </p>
      )}
      <div
        ref={scrollRef}
        role="tree"
        aria-labelledby={labelledBy}
        onKeyDown={onKeyDown}
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-4"
        data-testid="connection-list"
      >
        <div
          role="presentation"
          className="relative"
          style={{ height: virtualizer.getTotalSize() }}
        >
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
                menu={menuFor(row)}
              />
            );
          })}
        </div>
      </div>
      {/* Outside the tree, so that its keys do not reach the tree's. */}
      {importInto && <NewCollectionDialog {...importInto} onClose={() => setImportInto(null)} />}
    </>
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
  menu,
}: {
  row: TreeRow;
  tabbable: boolean;
  current: boolean;
  style: CSSProperties;
  onFocus: () => void;
  onActivate: () => void;
  onToggle: () => void;
  onDoubleClick: () => void;
  menu?: MenuItem[] | undefined;
}) {
  const expandable = isExpandable(row);
  const notice = row.kind === 'notice';
  const item = (
    <div
      role="treeitem"
      data-key={row.key}
      data-kind={row.kind}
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
      onKeyDown={(event) => {
        if (!menu || !isContextMenuKey(event)) return;
        event.preventDefault();
        event.stopPropagation();
        openContextMenu(event.currentTarget);
      }}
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
  return menu ? <ContextMenu items={menu}>{item}</ContextMenu> : item;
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
