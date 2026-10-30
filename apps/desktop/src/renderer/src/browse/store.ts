// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';
import type { CollectionType } from '@burrowly/shared';
import { useConnectionsUi } from '../connections/store';

/** A collection (or view) open in the main area. */
export interface CollectionTab {
  id: string;
  connectionId: string;
  database: string;
  collection: string;
  type: CollectionType;
}

export type CollectionTarget = Omit<CollectionTab, 'id'>;

/** Tree keys; JSON keeps names with any characters apart. */
export const connectionKey = (connectionId: string): string => `connection:${connectionId}`;
export const databaseKey = (connectionId: string, database: string): string =>
  `database:${JSON.stringify([connectionId, database])}`;
export const collectionKey = (connectionId: string, database: string, collection: string): string =>
  `collection:${JSON.stringify([connectionId, database, collection])}`;

/** Ids that tie the tab strip to the panel showing the active tab. */
export const tabPanelId = 'collection-tabpanel';
export const tabButtonId = (index: number): string => `collection-tab-${index}`;

interface BrowseUiState {
  /** Expanded connection and database nodes in the sidebar tree. */
  expanded: Record<string, true>;
  tabs: CollectionTab[];
  /** The tab shown in the main area; null shows the selected connection instead. */
  activeTabId: string | null;
  setExpanded: (key: string, expanded: boolean) => void;
  openTab: (target: CollectionTarget) => void;
  activateTab: (id: string) => void;
  closeTab: (id: string) => void;
  closeConnectionTabs: (connectionId: string) => void;
}

export const useBrowseUi = create<BrowseUiState>()((set) => ({
  expanded: {},
  tabs: [],
  activeTabId: null,
  setExpanded: (key, expanded) =>
    set((ui) => {
      if (expanded === Boolean(ui.expanded[key])) return ui;
      const next = { ...ui.expanded };
      if (expanded) next[key] = true;
      else delete next[key];
      return { expanded: next };
    }),
  openTab: (target) => {
    const id = collectionKey(target.connectionId, target.database, target.collection);
    set((ui) => ({
      tabs: ui.tabs.some((tab) => tab.id === id) ? ui.tabs : [...ui.tabs, { ...target, id }],
      activeTabId: id,
    }));
    useConnectionsUi.getState().select(null);
  },
  activateTab: (id) => {
    set({ activeTabId: id });
    useConnectionsUi.getState().select(null);
  },
  closeTab: (id) =>
    set((ui) => {
      const index = ui.tabs.findIndex((tab) => tab.id === id);
      if (index === -1) return ui;
      const tabs = ui.tabs.filter((tab) => tab.id !== id);
      if (ui.activeTabId !== id) return { tabs };
      // Show the neighbour that takes the closed tab's place, as browsers do.
      const next = tabs[index] ?? tabs[index - 1];
      return { tabs, activeTabId: next?.id ?? null };
    }),
  closeConnectionTabs: (connectionId) =>
    set((ui) => {
      const tabs = ui.tabs.filter((tab) => tab.connectionId !== connectionId);
      const keepActive = tabs.some((tab) => tab.id === ui.activeTabId);
      return { tabs, activeTabId: keepActive ? ui.activeTabId : null };
    }),
}));

// Selecting a connection shows its details, so no tab stays active behind it.
useConnectionsUi.subscribe((ui, previous) => {
  if (ui.selectedId !== null && ui.selectedId !== previous.selectedId) {
    useBrowseUi.setState({ activeTabId: null });
  }
});
