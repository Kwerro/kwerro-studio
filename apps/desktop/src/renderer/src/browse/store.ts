// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';
import type { EJsonMode } from '@burrowly/core';
import { emptyQuery, type CollectionType, type Query, type Sort } from '@burrowly/shared';
import { useConnectionsUi } from '../connections/store';

/** What to open: a collection (or view) of a connection. */
export interface CollectionTarget {
  connectionId: string;
  database: string;
  collection: string;
  type: CollectionType;
}

export const documentViews = ['tree', 'table', 'json'] as const;
export type DocumentView = (typeof documentViews)[number];

export const collectionSections = ['documents', 'stats', 'indexes', 'validation'] as const;
export type CollectionSection = (typeof collectionSections)[number];

/** The parts of the last query run, apart from its sort (which is `sort`). */
export type AppliedQuery = Pick<Query, 'filter' | 'projection' | 'skip' | 'limit'>;

/** Which documents a tab shows and how; every view of the tab reads the same page. */
export interface TabQuery {
  /** The query bar's text as typed, which may not have been run yet. */
  draft: Query;
  /** The query whose results are shown. */
  applied: AppliedQuery;
  /** Whether the projection, sort, skip and limit fields are shown. */
  optionsOpen: boolean;
  /** The sort of the results shown, as ordered pairs (from the query or a header click). */
  sort: Sort;
  /** Where the page shown starts, counted within the query's results. */
  skip: number;
  /** Where each earlier page started, so "previous" returns exactly there. */
  previousSkips: number[];
  pageSize: number;
  /** The part of the collection on show: documents, statistics, indexes or validation. */
  section: CollectionSection;
  view: DocumentView;
  jsonMode: EJsonMode;
}

/** A collection open in the main area. */
export interface CollectionTab extends CollectionTarget, TabQuery {
  id: string;
}

export const DEFAULT_PAGE_SIZE = 50;

export const noQuery: AppliedQuery = { filter: '', projection: '', skip: 0, limit: 0 };

const initialQuery: TabQuery = {
  draft: emptyQuery,
  applied: noQuery,
  optionsOpen: false,
  sort: [],
  skip: 0,
  previousSkips: [],
  pageSize: DEFAULT_PAGE_SIZE,
  section: 'documents',
  view: 'tree',
  jsonMode: 'relaxed',
};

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
  updateTab: (id: string, update: (tab: CollectionTab) => Partial<TabQuery>) => void;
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
      tabs: ui.tabs.some((tab) => tab.id === id)
        ? ui.tabs
        : [...ui.tabs, { ...target, ...initialQuery, id }],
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
  updateTab: (id, update) =>
    set((ui) => ({
      tabs: ui.tabs.map((tab) => (tab.id === id ? { ...tab, ...update(tab) } : tab)),
    })),
}));

// Selecting a connection shows its details, so no tab stays active behind it.
useConnectionsUi.subscribe((ui, previous) => {
  if (ui.selectedId !== null && ui.selectedId !== previous.selectedId) {
    useBrowseUi.setState({ activeTabId: null });
  }
});
