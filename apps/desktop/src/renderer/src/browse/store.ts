// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';
import { type EJsonMode } from '@burrowly/core';
import {
  emptyQuery,
  type CollectionSection,
  type CollectionType,
  type DocumentView,
  type Query,
  type QueryEditorMode,
  type QueryText,
  type ScriptWriteRunResponse,
  type ServerSection,
  type Sort,
} from '@burrowly/shared';
import { emptyPipeline, type TabPipeline } from '../aggregate/pipeline-state';
import { useConnectionsUi } from '../connections/store';
import { scriptAfterFields } from '../query/script-draft';

/** What to open: a collection (or view) of a connection. */
export interface CollectionTarget {
  connectionId: string;
  database: string;
  collection: string;
  type: CollectionType;
}

export {
  collectionSections,
  documentViews,
  queryEditorModes,
  type CollectionSection,
  type DocumentView,
  type QueryEditorMode,
} from '@burrowly/shared';

/**
 * The parts of the last query run, apart from its sort (which is `sort`).
 * A Script-mode find with cursor options (`hint`, `collation`, …) also
 * carries its statement, which main reads them from.
 */
export type AppliedQuery = Pick<Query, 'filter' | 'projection' | 'skip' | 'limit'> & {
  script?: string;
};

/** Where a result's documents come from: a collection of the tab's database. */
export interface ResultSource {
  collection: string;
  type: CollectionType;
}

/** A result of a script run, with where it was paged to. */
export interface ResultView extends ResultSource {
  /** A short name for its tab, e.g. `orders.find({ status: "A" })`. */
  label: string;
  /** Its statement as written in the script, shown on hover. */
  text: string;
  /**
   * How it runs: a find pages through its documents (`browse:find`), an
   * aggregate through its output (`aggregate:run`, read-only, as Milestone
   * 6's results); a `watch` is a live list of changes; any other statement
   * is run once by main (`script:run`). A `write` shows what a confirmed
   * write did; it is never run again.
   */
  run: 'find' | 'aggregate' | 'script' | 'watch' | 'write';
  /** For a write: its summary, as main returned it. */
  written?: ScriptWriteRunResponse;
  applied: AppliedQuery;
  sort: Sort;
  skip: number;
  previousSkips: number[];
  /** Its query, kept in history once its first page is read. */
  record: QueryText;
}

/** Which documents a tab shows and how; every view of the tab reads the same page. */
export interface TabQuery {
  editorMode: QueryEditorMode;
  /** The query bar's text as typed in Fields mode, which may not have been run yet. */
  draft: Query;
  /** The query as typed in Script mode. */
  script: string;
  /** The query whose results are shown. */
  applied: AppliedQuery;
  /**
   * Results of a script run, one tab per query; empty after a Fields-mode
   * run. The one shown lives in `applied`, `sort`, `skip`, `previousSkips`
   * and `resultSource`; its saved copy here is refreshed when another is shown.
   */
  results: ResultView[];
  activeResult: number;
  /** The collection the shown result reads from; null for the tab's own collection. */
  resultSource: ResultSource | null;
  /**
   * The shown result's query as the user wrote it, kept in the collection's
   * history once its first page is read; null when there is nothing to keep.
   */
  record: QueryText | null;
  /** Counts runs, so running the same query again fetches fresh results. */
  runId: number;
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
  /** Top-level fields the table does not show, on every page; a session does not keep them. */
  hiddenColumns?: string[];
  /** The aggregation pipeline being built on this collection. */
  pipeline: TabPipeline;
}

/** A collection open in the main area. */
export interface CollectionTab extends CollectionTarget, TabQuery {
  kind: 'collection';
  /** The collection's key for its first tab; a duplicate's id adds `#<uuid>`. */
  id: string;
  /** A name of its own, e.g. a duplicate's "orders (duplicate)". */
  title?: string;
}

/** A shell open in the main area; what it shows lives in the shell store. */
export interface ShellTab {
  kind: 'shell';
  id: string;
  connectionId: string;
  database: string;
  /** A name of its own, e.g. a duplicate's. */
  title?: string;
}

export { serverSections, type ServerSection } from '@burrowly/shared';

/** A connection's server: its status, operations, users and roles. One per connection. */
export interface ServerTab {
  kind: 'server';
  id: string;
  connectionId: string;
  section: ServerSection;
  /** The database whose users and roles are shown; null for the whole deployment. */
  database: string | null;
}

/**
 * A compare of two collections or query results. Its connection and
 * database are the left side's; the results live in main and in the
 * compare store, so a session never keeps this tab.
 */
export interface CompareTab {
  kind: 'compare';
  id: string;
  connectionId: string;
  database: string;
  compareId: string;
  /** The sides as the tab names them, such as `shop.orders` and `shop.orders (query)`. */
  left: string;
  right: string;
}

export type OpenTab = CollectionTab | ShellTab | ServerTab | CompareTab;

/** The one server tab a connection has. */
export const serverTabId = (connectionId: string): string => `server:${connectionId}`;

export const isCollectionTab = (tab: OpenTab): tab is CollectionTab => tab.kind === 'collection';

export const DEFAULT_PAGE_SIZE = 50;

export const noQuery: AppliedQuery = { filter: '', projection: '', skip: 0, limit: 0 };

/** A new tab's query and views: nothing typed or run yet. */
export const initialQuery: TabQuery = {
  editorMode: 'fields',
  draft: emptyQuery,
  script: '',
  applied: noQuery,
  results: [],
  activeResult: 0,
  resultSource: null,
  record: null,
  runId: 0,
  optionsOpen: false,
  sort: [],
  skip: 0,
  previousSkips: [],
  pageSize: DEFAULT_PAGE_SIZE,
  section: 'documents',
  view: 'tree',
  jsonMode: 'relaxed',
  pipeline: emptyPipeline,
};

/** Tree keys; JSON keeps names with any characters apart. */
export const connectionKey = (connectionId: string): string => `connection:${connectionId}`;
export const databaseKey = (connectionId: string, database: string): string =>
  `database:${JSON.stringify([connectionId, database])}`;
export const collectionKey = (connectionId: string, database: string, collection: string): string =>
  `collection:${JSON.stringify([connectionId, database, collection])}`;

/** The collection a tab shows, as `collectionKey` names it; null for other tabs. */
export const tabCollectionKey = (tab: OpenTab | undefined): string | null =>
  tab?.kind === 'collection' ? collectionKey(tab.connectionId, tab.database, tab.collection) : null;

/** Ids that tie the tab strip to the panel showing the active tab. */
export const tabPanelId = 'collection-tabpanel';
export const tabButtonId = (index: number): string => `collection-tab-${index}`;

interface BrowseUiState {
  /** Expanded connection and database nodes in the sidebar tree. */
  expanded: Record<string, true>;
  tabs: OpenTab[];
  /** The tab shown in the main area; null shows the selected connection instead. */
  activeTabId: string | null;
  setExpanded: (key: string, expanded: boolean) => void;
  /**
   * Shows a collection's tab, opening it if needed. With `mode: 'script'`
   * the tab shows the Script editor (switching an open tab to it). With a
   * section, the tab shows that section.
   */
  openTab: (
    target: CollectionTarget,
    options?: { mode?: QueryEditorMode; section?: CollectionSection },
  ) => void;
  /** Opens a compare's tab and shows it (again, if it is open). */
  openCompareTab: (tab: Omit<CompareTab, 'kind' | 'id'>) => void;
  /** Opens a new shell tab and shows it; returns its id. */
  openShellTab: (target: { connectionId: string; database: string }) => string;
  /** A shell's database changed (`use`). */
  setShellDatabase: (id: string, database: string) => void;
  /**
   * Shows a connection's server tab on a section, opening it if needed. For
   * users and roles, `database` picks the database (null for all).
   */
  openServerTab: (connectionId: string, section: ServerSection, database?: string | null) => void;
  setServerSection: (id: string, section: ServerSection, database?: string | null) => void;
  activateTab: (id: string) => void;
  closeTab: (id: string) => void;
  closeConnectionTabs: (connectionId: string) => void;
  /** Replaces every open tab, as opening a session does. */
  replaceTabs: (tabs: OpenTab[], activeTabId: string | null) => void;
  updateTab: (id: string, update: (tab: CollectionTab) => Partial<TabQuery>) => void;
  /** Puts a tab right after another and shows it, as Duplicate does. */
  placeAfter: (id: string, afterId: string) => void;
  /** Gives a collection or shell tab a name of its own. */
  setTitle: (id: string, title: string) => void;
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
  openTab: (target, options = {}) => {
    const id = collectionKey(target.connectionId, target.database, target.collection);
    // A script Fields cannot hold (several queries, say) stays as typed.
    const toScript = (tab: TabQuery): Partial<TabQuery> => ({
      editorMode: 'script',
      script: scriptAfterFields(tab.script, tab.draft, target.collection),
    });
    set((ui) => {
      const open = ui.tabs.filter(isCollectionTab).find((tab) => tab.id === id);
      const section = options.section ? { section: options.section } : {};
      if (!open) {
        const tab: CollectionTab = {
          ...target,
          ...initialQuery,
          ...section,
          kind: 'collection',
          id,
        };
        const opened = options.mode === 'script' ? { ...tab, ...toScript(tab) } : tab;
        return { tabs: [...ui.tabs, opened], activeTabId: id };
      }
      const switching = options.mode === 'script' && open.editorMode !== 'script';
      const changed = switching || options.section !== undefined;
      return {
        tabs: changed
          ? ui.tabs.map((tab) =>
              tab.id === id && isCollectionTab(tab)
                ? { ...tab, ...(switching && toScript(tab)), ...section }
                : tab,
            )
          : ui.tabs,
        activeTabId: id,
      };
    });
    useConnectionsUi.getState().select(null);
  },
  openCompareTab: (compare) => {
    const id = `compare:${compare.compareId}`;
    set((ui) => ({
      tabs: ui.tabs.some((tab) => tab.id === id)
        ? ui.tabs
        : [...ui.tabs, { ...compare, kind: 'compare', id }],
      activeTabId: id,
    }));
    useConnectionsUi.getState().select(null);
  },
  openShellTab: ({ connectionId, database }) => {
    const id = `shell:${crypto.randomUUID()}`;
    set((ui) => ({
      tabs: [...ui.tabs, { kind: 'shell', id, connectionId, database }],
      activeTabId: id,
    }));
    useConnectionsUi.getState().select(null);
    return id;
  },
  setShellDatabase: (id, database) =>
    set((ui) => ({
      tabs: ui.tabs.map((tab) =>
        tab.id === id && tab.kind === 'shell' && tab.database !== database
          ? { ...tab, database }
          : tab,
      ),
    })),
  openServerTab: (connectionId, section, database) => {
    const id = serverTabId(connectionId);
    set((ui) => {
      const open = ui.tabs.some((tab) => tab.id === id);
      const tab: ServerTab = {
        kind: 'server',
        id,
        connectionId,
        section,
        database: database ?? null,
      };
      return {
        tabs: open
          ? ui.tabs.map((other) =>
              other.id === id && other.kind === 'server'
                ? { ...other, section, ...(database !== undefined && { database }) }
                : other,
            )
          : [...ui.tabs, tab],
        activeTabId: id,
      };
    });
    useConnectionsUi.getState().select(null);
  },
  setServerSection: (id, section, database) =>
    set((ui) => ({
      tabs: ui.tabs.map((tab) =>
        tab.id === id && tab.kind === 'server'
          ? { ...tab, section, ...(database !== undefined && { database }) }
          : tab,
      ),
    })),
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
  replaceTabs: (tabs, activeTabId) => {
    set({
      tabs,
      activeTabId:
        activeTabId !== null && tabs.some((tab) => tab.id === activeTabId) ? activeTabId : null,
    });
    if (activeTabId !== null) useConnectionsUi.getState().select(null);
  },
  updateTab: (id, update) =>
    set((ui) => ({
      tabs: ui.tabs.map((tab) =>
        tab.id === id && isCollectionTab(tab) ? { ...tab, ...update(tab) } : tab,
      ),
    })),
  placeAfter: (id, afterId) =>
    set((ui) => {
      const moved = ui.tabs.find((tab) => tab.id === id);
      const rest = ui.tabs.filter((tab) => tab.id !== id);
      const at = rest.findIndex((tab) => tab.id === afterId);
      if (!moved || at === -1) return ui;
      return { tabs: [...rest.slice(0, at + 1), moved, ...rest.slice(at + 1)], activeTabId: id };
    }),
  setTitle: (id, title) =>
    set((ui) => ({
      tabs: ui.tabs.map((tab) =>
        tab.id === id && (tab.kind === 'collection' || tab.kind === 'shell')
          ? { ...tab, title }
          : tab,
      ),
    })),
}));

// Selecting a connection shows its details, so no tab stays active behind it.
useConnectionsUi.subscribe((ui, previous) => {
  if (ui.selectedId !== null && ui.selectedId !== previous.selectedId) {
    useBrowseUi.setState({ activeTabId: null });
  }
});
