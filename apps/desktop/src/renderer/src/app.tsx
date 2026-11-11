// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CollectionTabView } from './browse/collection-tab';
import { CopyStatus } from './browse/copy-status';
import { tabButtonId, tabPanelId, useBrowseUi } from './browse/store';
import { TabStrip } from './browse/tab-strip';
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
const REPORT_ISSUE_URL = 'https://github.com/Burrowly-DB/burrowly/issues/new';

export function App() {
  useConnectionStateSync();
  const { data } = useConnectionList();
  const selectedId = useConnectionsUi((ui) => ui.selectedId);
  const selected = data?.connections.find((c) => c.profile.id === selectedId);
  const tabs = useBrowseUi((ui) => ui.tabs);
  const activeTabId = useBrowseUi((ui) => ui.activeTabId);
  const activeIndex = tabs.findIndex((tab) => tab.id === activeTabId);
  const activeTab = tabs[activeIndex];
  const openEditor = useConnectionsUi((ui) => ui.openEditor);
  const states = useConnectionsUi((ui) => ui.states);
  const openServerTab = useBrowseUi((ui) => ui.openServerTab);
  const queryClient = useQueryClient();

  // The connection a command acts on: the front tab's, else the one selected in the sidebar.
  const connectionId = activeTab?.connectionId ?? selectedId;
  const status = connectionId ? states[connectionId]?.status : undefined;
  const connected = status === 'connected' || status === 'reconnecting';

  useGlobalShortcuts();
  useEffect(() => window.burrowly.app.onMenuCommand(({ command }) => runCommand(command)), []);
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
          {activeTab ? (
            <div
              role="tabpanel"
              id={tabPanelId}
              aria-labelledby={tabButtonId(activeIndex)}
              className="absolute inset-0"
            >
              {activeTab.kind === 'shell' ? (
                <ShellTabView key={activeTab.id} tab={activeTab} />
              ) : activeTab.kind === 'server' ? (
                <ServerTabView key={activeTab.id} tab={activeTab} />
              ) : activeTab.kind === 'compare' ? (
                <CompareTabView key={activeTab.id} tab={activeTab} />
              ) : (
                <CollectionTabView key={activeTab.id} tab={activeTab} />
              )}
            </div>
          ) : selected && data ? (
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
      <SessionUi />
      <CompareDialog />
      <ConnectionEditorHost />
      <DeleteConnectionDialog />
      <CopyStatus />
      <ConnectionFilesHost />
    </div>
  );
}
