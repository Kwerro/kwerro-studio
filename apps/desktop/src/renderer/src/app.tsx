// SPDX-License-Identifier: GPL-3.0-or-later

import { Welcome } from './components/welcome';
import { ConnectionDetails } from './connections/connection-details';
import { ConnectionSidebar } from './connections/connection-sidebar';
import { ConnectionEditorHost, DeleteConnectionDialog } from './connections/dialogs';
import { useConnectionList, useConnectionStateSync } from './connections/queries';
import { useConnectionsUi } from './connections/store';

export function App() {
  useConnectionStateSync();
  const { data } = useConnectionList();
  const selectedId = useConnectionsUi((ui) => ui.selectedId);
  const selected = data?.connections.find((c) => c.profile.id === selectedId);

  return (
    <div className="flex h-full">
      <ConnectionSidebar />
      <main className="min-w-0 flex-1 overflow-y-auto">
        {selected && data ? (
          <ConnectionDetails
            key={selected.profile.id}
            connection={selected}
            secretStorage={data.secretStorage}
          />
        ) : (
          <Welcome />
        )}
      </main>
      <ConnectionEditorHost />
      <DeleteConnectionDialog />
    </div>
  );
}
