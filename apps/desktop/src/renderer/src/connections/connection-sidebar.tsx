// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { SecretStorageStatus } from '@burrowly/shared';
import { Button, Input, Menu } from '@burrowly/ui';
import { NavigatorTree } from '../browse/navigator-tree';
import { CompareJobs } from '../compare/compare-jobs';
import { SessionBar } from '../sessions/session-bar';
import { DumpCentre } from '../transfer/dump-centre';
import { browseRootKey } from '../browse/queries';
import { errorMessage } from '../error-message';
import { t } from '../i18n';
import { importConnections, openConnectionExport } from './connection-files-state';
import { connectionsQueryKey, useConnectionList } from './queries';
import { SidebarSplitter } from './sidebar-splitter';
import { useSidebarWidth } from './sidebar-width';
import { useConnectionsUi } from './store';

export function ConnectionSidebar() {
  const list = useConnectionList();
  const openEditor = useConnectionsUi((ui) => ui.openEditor);
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const width = useSidebarWidth((state) => state.width);

  return (
    <aside
      data-area="sidebar"
      className="relative flex shrink-0 flex-col border-r border-border bg-sidebar"
      style={{ width }}
    >
      <SidebarSplitter />
      <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-3">
        <h1 className="text-lg font-bold text-primary">{t('app.title')}</h1>
        <Button size="sm" onClick={() => openEditor({ kind: 'new' })}>
          {t('sidebar.new')}
        </Button>
      </div>
      <SessionBar />
      {list.data && <StorageWarning status={list.data.secretStorage} />}
      <nav aria-labelledby="sidebar-heading" className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between px-4 pt-1 pb-1">
          <h2
            id="sidebar-heading"
            className="text-xs font-semibold tracking-wide text-muted uppercase"
          >
            {t('sidebar.heading')}
          </h2>
          <div className="flex items-center">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void queryClient.invalidateQueries({ queryKey: browseRootKey })}
            >
              {t('sidebar.refresh')}
            </Button>
            <Menu
              trigger={
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t('sidebar.more')}
                  title={t('sidebar.more')}
                >
                  ⋯
                </Button>
              }
              items={[
                {
                  label: t('sidebar.import'),
                  onSelect: () =>
                    void importConnections(
                      () => void queryClient.invalidateQueries({ queryKey: connectionsQueryKey }),
                    ),
                },
                {
                  label: t('sidebar.export'),
                  onSelect: openConnectionExport,
                  disabled: (list.data?.connections.length ?? 0) === 0,
                },
              ]}
            />
          </div>
        </div>
        {list.isPending && <p className="px-4 text-sm text-muted">{t('sidebar.loading')}</p>}
        {list.isError && (
          <p role="alert" className="px-4 text-sm text-danger">
            {t('sidebar.loadFailed', { message: errorMessage(list.error) })}
          </p>
        )}
        {list.data?.connections.length === 0 && (
          <p className="px-4 text-sm text-muted">{t('sidebar.empty')}</p>
        )}
        {list.data && list.data.connections.length > 0 && (
          <>
            <div className="px-3 pb-2">
              <Input
                type="search"
                aria-label={t('sidebar.search')}
                placeholder={t('sidebar.search')}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && search !== '') {
                    event.preventDefault();
                    setSearch('');
                  } else if (event.key === 'ArrowDown' || event.key === 'Enter') {
                    // Into the tree: its row in the Tab order, or the first collection found.
                    const tree = document.querySelector('[data-testid="connection-list"]');
                    const row =
                      event.key === 'Enter'
                        ? tree?.querySelector<HTMLElement>('[data-kind="collection"]')
                        : tree?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]');
                    if (!row) return;
                    event.preventDefault();
                    if (event.key === 'Enter') row.click();
                    else row.focus();
                  }
                }}
                className="h-8 text-sm"
              />
            </div>
            <NavigatorTree
              connections={list.data.connections}
              labelledBy="sidebar-heading"
              search={search}
            />
          </>
        )}
      </nav>
      <CompareJobs />
      <DumpCentre />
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
