// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { cn } from '@kwerro/ui';
import { CollectionTabView } from './browse/collection-tab';
import { CopyStatus } from './browse/copy-status';
import { tabButtonId, tabPanelId, useBrowseUi } from './browse/store';
import { TabActive } from './browse/tab-activity';
import { TabStrip } from './browse/tab-strip';
import { AboutDialog } from './components/about-dialog';
import { Welcome } from './components/welcome';
import { ConnectionDetails } from './connections/connection-details';
import { ConnectionFilesHost } from './connections/connection-files';
import { ConnectionSidebar } from './connections/connection-sidebar';
import { ConnectionEditorHost, DeleteConnectionDialog } from './connections/dialogs';
import { useConnectionList, useConnectionStateSync } from './connections/queries';
import { useConnectionsUi } from './connections/store';
import { moveToArea } from './commands/areas';
import { CommandPalette } from './palette/command-palette';
import { SettingsDialog } from './settings/settings-dialog';
import { followUpdateStatus } from './settings/update-store';
import { ShortcutSheet } from './settings/shortcut-sheet';
import { runCommand, useCommand, useGlobalShortcuts } from './commands/registry';
import { ServerTabView } from './server/server-tab';
import { DEFAULT_SHELL_DATABASE, openShell } from './shell/shell-store';
import { ShellTabView } from './shell/shell-tab';
import { CompareDialog } from './compare/compare-dialog';
import { useCompareUi } from './compare/compare-store';
import { CompareTabView } from './compare/compare-tab';
import { ReconnectBar } from './sessions/reconnect-offer';
import { SessionUi } from './sessions/session-ui';
import { beginSessions } from './sessions/start-up';

/** Where problems are reported: a new issue on the project's GitHub. */
const REPORT_ISSUE_URL = 'https://github.com/Kwerro/kwerro-studio/issues/new';

export function App() {
  useConnectionStateSync();
  const { data } = useConnectionList();
  const selectedId = useConnectionsUi((ui) => ui.selectedId);
  const selected = data?.connections.find((c) => c.profile.id === selectedId);
  const tabs = useBrowseUi((ui) => ui.tabs);
  const activeTabId = useBrowseUi((ui) => ui.activeTabId);
  const activeIndex = tabs.findIndex((tab) => tab.id === activeTabId);
  const activeTab = tabs[activeIndex];
  // Tabs mount when first shown (a restored session reads only the front one), then stay.
  const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set());
  if (activeTabId !== null && !shown.has(activeTabId)) {
    setShown(
      new Set([...shown].filter((id) => tabs.some((tab) => tab.id === id)).concat(activeTabId)),
    );
  }
  const openEditor = useConnectionsUi((ui) => ui.openEditor);
  const states = useConnectionsUi((ui) => ui.states);
  const openServerTab = useBrowseUi((ui) => ui.openServerTab);
  const queryClient = useQueryClient();

  // The connection a command acts on: the front tab's, else the one selected in the sidebar.
  const connectionId = activeTab?.connectionId ?? selectedId;
  const status = connectionId ? states[connectionId]?.status : undefined;
  const connected = status === 'connected' || status === 'reconnecting';

  useGlobalShortcuts();
  useEffect(() => window.kwerro.app.onMenuCommand(({ command }) => runCommand(command)), []);
  useEffect(followUpdateStatus, []);
  useEffect(beginSessions, []);
  useCommand('help.reportIssue', () => {
    window.open(REPORT_ISSUE_URL, '_blank', 'noopener');
  });
  useCommand('connection.new', () => openEditor({ kind: 'new' }));
  useCommand('view.refresh', () => void queryClient.invalidateQueries());
  useCommand('area.next', () => moveToArea(1));
  useCommand('area.previous', () => moveToArea(-1));
  useCommand(
    'shell.open',
    () => {
      if (!connectionId) return;
      const database =
        activeTab && activeTab.kind !== 'server'
          ? activeTab.database
          : (activeTab?.database ?? DEFAULT_SHELL_DATABASE);
      openShell({ connectionId, database });
    },
    connected,
  );
  useCommand('server.open', () => connectionId && openServerTab(connectionId, 'status'), connected);
  useCommand('compare.open', () =>
    useCompareUi.getState().openSetup(
      activeTab?.kind === 'collection'
        ? {
            connectionId: activeTab.connectionId,
            database: activeTab.database,
            collection: activeTab.collection,
          }
        : null,
    ),
  );

  return (
    <div className="flex h-full">
      <ConnectionSidebar />
      <main className="flex min-w-0 flex-1 flex-col">
        <ReconnectBar />
        <TabStrip />
        <div
          data-area="content"
          tabIndex={-1}
          className="relative min-h-0 flex-1 overflow-y-auto focus:outline-none"
        >
          {tabs.map((tab, index) => {
            const active = index === activeIndex;
            if (!active && !shown.has(tab.id)) return null;
            // Every open tab stays mounted, so coming back finds its results and scroll as
            // left. Hidden ones keep their layout (visibility, not display: a box that is not
            // laid out loses its scroll position) and take no focus, clicks or screen reader.
            return (
              <div
                key={tab.id}
                {...(active
                  ? { role: 'tabpanel', id: tabPanelId, 'aria-labelledby': tabButtonId(index) }
                  : { inert: true, 'aria-hidden': true })}
                className={cn('absolute inset-0', !active && 'invisible')}
              >
                <TabActive.Provider value={active}>
                  {tab.kind === 'shell' ? (
                    <ShellTabView tab={tab} />
                  ) : tab.kind === 'server' ? (
                    <ServerTabView tab={tab} />
                  ) : tab.kind === 'compare' ? (
                    <CompareTabView tab={tab} />
                  ) : (
                    <CollectionTabView tab={tab} />
                  )}
                </TabActive.Provider>
              </div>
            );
          })}
          {activeTab ? null : selected && data ? (
            <ConnectionDetails
              key={selected.profile.id}
              connection={selected}
              secretStorage={data.secretStorage}
            />
          ) : (
            <Welcome />
          )}
        </div>
      </main>
      <CommandPalette />
      <SettingsDialog />
      <ShortcutSheet />
      <AboutDialog />
      <SessionUi />
      <CompareDialog />
      <ConnectionEditorHost />
      <DeleteConnectionDialog />
      <CopyStatus />
      <ConnectionFilesHost />
    </div>
  );
}
