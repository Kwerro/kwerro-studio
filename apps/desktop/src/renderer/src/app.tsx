// SPDX-License-Identifier: GPL-3.0-or-later

import { CollectionTabView } from './browse/collection-tab';
import { tabButtonId, tabPanelId, useBrowseUi } from './browse/store';
import { TabStrip } from './browse/tab-strip';
import { Welcome } from './components/welcome';
import { ConnectionDetails } from './connections/connection-details';
import { ConnectionSidebar } from './connections/connection-sidebar';
import { ConnectionEditorHost, DeleteConnectionDialog } from './connections/dialogs';
import { useConnectionList, useConnectionStateSync } from './connections/queries';
import { useConnectionsUi } from './connections/store';
import { ServerTabView } from './server/server-tab';
import { ShellTabView } from './shell/shell-tab';

export function App() {
  useConnectionStateSync();
  const { data } = useConnectionList();
  const selectedId = useConnectionsUi((ui) => ui.selectedId);
  const selected = data?.connections.find((c) => c.profile.id === selectedId);
  const tabs = useBrowseUi((ui) => ui.tabs);
  const activeTabId = useBrowseUi((ui) => ui.activeTabId);
  const activeIndex = tabs.findIndex((tab) => tab.id === activeTabId);
  const activeTab = tabs[activeIndex];

  return (
    <div className="flex h-full">
      <ConnectionSidebar />
      <main className="flex min-w-0 flex-1 flex-col">
        <TabStrip />
        <div className="relative min-h-0 flex-1 overflow-y-auto">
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
      <ConnectionEditorHost />
      <DeleteConnectionDialog />
    </div>
  );
}
