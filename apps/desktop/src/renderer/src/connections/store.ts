// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';
import type { ConnectionState } from '@burrowly/shared';

/** What the editor dialog is working on. */
export type EditorTarget =
  { kind: 'new' } | { kind: 'edit'; id: string } | { kind: 'duplicate'; id: string };

interface ConnectionsUiState {
  /** Live state per connection id, pushed by the main process. */
  states: Record<string, ConnectionState>;
  selectedId: string | null;
  editor: EditorTarget | null;
  deletingId: string | null;
  collapsedFolders: Record<string, true>;
  applyState: (state: ConnectionState) => void;
  select: (id: string | null) => void;
  openEditor: (target: EditorTarget) => void;
  closeEditor: () => void;
  askDelete: (id: string | null) => void;
  toggleFolder: (path: string) => void;
}

export const useConnectionsUi = create<ConnectionsUiState>()((set) => ({
  states: {},
  selectedId: null,
  editor: null,
  deletingId: null,
  collapsedFolders: {},
  applyState: (state) => set((ui) => ({ states: { ...ui.states, [state.id]: state } })),
  select: (selectedId) => set({ selectedId }),
  openEditor: (editor) => set({ editor }),
  closeEditor: () => set({ editor: null }),
  askDelete: (deletingId) => set({ deletingId }),
  toggleFolder: (path) =>
    set(({ collapsedFolders }) => {
      const next = { ...collapsedFolders };
      if (next[path]) delete next[path];
      else next[path] = true;
      return { collapsedFolders: next };
    }),
}));

/** The live state of one connection; `disconnected` until it has one. */
export function useConnectionState(id: string): ConnectionState {
  return useConnectionsUi((ui) => ui.states[id]) ?? { id, status: 'disconnected' };
}
