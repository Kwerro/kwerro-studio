// SPDX-License-Identifier: GPL-3.0-or-later

import type { SecretStorageStatus, StoredConnection } from '@burrowly/shared';
import { Button, cn } from '@burrowly/ui';
import { errorMessage } from '../error-message';
import { t } from '../i18n';
import { colorSwatches } from './colors';
import { statusMessages } from './connection-text';
import { buildFolderTree, type FolderNode } from './folders';
import { useConnectionList } from './queries';
import { StatusDot } from './status-indicator';
import { useConnectionState, useConnectionsUi } from './store';

const INDENT_PX = 14;

export function ConnectionSidebar() {
  const list = useConnectionList();
  const openEditor = useConnectionsUi((ui) => ui.openEditor);

  return (
    <aside className="flex w-72 shrink-0 flex-col border-r border-border bg-sidebar">
      <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-3">
        <h1 className="text-lg font-bold text-primary">{t('app.title')}</h1>
        <Button size="sm" onClick={() => openEditor({ kind: 'new' })}>
          {t('sidebar.new')}
        </Button>
      </div>
      {list.data && <StorageWarning status={list.data.secretStorage} />}
      <nav aria-labelledby="sidebar-heading" className="flex min-h-0 flex-1 flex-col">
        <h2
          id="sidebar-heading"
          className="px-4 pt-1 pb-1 text-xs font-semibold tracking-wide text-muted uppercase"
        >
          {t('sidebar.heading')}
        </h2>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4" data-testid="connection-list">
          {list.isPending && <p className="px-2 text-sm text-muted">{t('sidebar.loading')}</p>}
          {list.isError && (
            <p role="alert" className="px-2 text-sm text-danger">
              {t('sidebar.loadFailed', { message: errorMessage(list.error) })}
            </p>
          )}
          {list.data?.connections.length === 0 && (
            <p className="px-2 text-sm text-muted">{t('sidebar.empty')}</p>
          )}
          {list.data && list.data.connections.length > 0 && (
            <FolderContents node={buildFolderTree(list.data.connections)} depth={0} />
          )}
        </div>
      </nav>
    </aside>
  );
}

function StorageWarning({ status }: { status: SecretStorageStatus }) {
  if (status === 'secure') return null;
  const weak = status === 'weak';
  return (
    <div
      role="status"
      className="mx-3 mb-2 rounded-md bg-warning-soft px-3 py-2 text-xs text-warning"
      data-testid="storage-warning"
    >
      <p className="font-semibold">
        {t(weak ? 'storage.weak.title' : 'storage.unavailable.title')}
      </p>
      <p>{t(weak ? 'storage.weak.body' : 'storage.unavailable.body')}</p>
    </div>
  );
}

function FolderContents({ node, depth }: { node: FolderNode; depth: number }) {
  const collapsed = useConnectionsUi((ui) => ui.collapsedFolders);
  return (
    <ul className="flex flex-col gap-px">
      {node.folders.map((folder) => (
        <li key={folder.path}>
          <FolderRow folder={folder} depth={depth} expanded={!collapsed[folder.path]} />
          {!collapsed[folder.path] && <FolderContents node={folder} depth={depth + 1} />}
        </li>
      ))}
      {node.connections.map((connection) => (
        <li key={connection.profile.id}>
          <ConnectionRow connection={connection} depth={depth} />
        </li>
      ))}
    </ul>
  );
}

function FolderRow({
  folder,
  depth,
  expanded,
}: {
  folder: FolderNode;
  depth: number;
  expanded: boolean;
}) {
  const toggleFolder = useConnectionsUi((ui) => ui.toggleFolder);
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={() => toggleFolder(folder.path)}
      style={{ paddingLeft: 8 + depth * INDENT_PX }}
      className="flex w-full items-center gap-1.5 rounded py-1 pr-2 text-left text-sm font-medium text-muted hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
    >
      <span
        aria-hidden
        className={cn('inline-block w-3 text-[10px] transition-transform', expanded && 'rotate-90')}
      >
        ▶
      </span>
      <span className="truncate">{folder.name}</span>
    </button>
  );
}

function ConnectionRow({ connection, depth }: { connection: StoredConnection; depth: number }) {
  const { profile } = connection;
  const { status } = useConnectionState(profile.id);
  const selected = useConnectionsUi((ui) => ui.selectedId === profile.id);
  const select = useConnectionsUi((ui) => ui.select);

  return (
    <button
      type="button"
      aria-current={selected ? 'true' : undefined}
      onClick={() => select(profile.id)}
      onDoubleClick={() => {
        if (status === 'disconnected' || status === 'error') {
          void window.burrowly.connections.connect({ id: profile.id }).catch(() => undefined);
        }
      }}
      style={{ paddingLeft: 8 + depth * INDENT_PX + 16 }}
      className={cn(
        'flex w-full items-center gap-2 rounded py-1.5 pr-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-focus',
        selected ? 'bg-hover font-semibold' : 'hover:bg-hover',
      )}
    >
      <span
        aria-hidden
        className={cn('size-2.5 shrink-0 rounded-sm', colorSwatches[profile.color])}
      />
      <span className="min-w-0 flex-1 truncate">{profile.name}</span>
      {profile.readOnly && (
        <span className="text-[10px] text-muted uppercase">{t('sidebar.readOnly')}</span>
      )}
      <StatusDot status={status} />
      <span className="sr-only">{t(statusMessages[status])}</span>
    </button>
  );
}
