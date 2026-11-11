// SPDX-License-Identifier: GPL-3.0-or-later

import {
  SESSION_TABS_MAX,
  type SessionCollectionTab,
  type SessionSnapshot,
  type SessionTab,
} from '@burrowly/shared';
import { emptyPipeline } from '../aggregate/pipeline-state';
import {
  collectionKey,
  initialQuery,
  serverTabId,
  type CollectionTab,
  type OpenTab,
} from '../browse/store';

/**
 * What a session keeps of the open tabs, and the tabs it opens again. Only
 * what the user typed and chose is kept: never results, output, pages or
 * anything read from a server. Nothing kept is ever run on opening.
 */

/** A shell's input as typed, by tab id; the shell store holds it. */
export type ShellDrafts = Readonly<Record<string, string | undefined>>;

function collectionPart(tab: CollectionTab): SessionCollectionTab {
  return {
    kind: 'collection',
    connectionId: tab.connectionId,
    database: tab.database,
    collection: tab.collection,
    ...(tab.title && { title: tab.title }),
    type: tab.type,
    editorMode: tab.editorMode,
    draft: tab.draft,
    script: tab.script,
    optionsOpen: tab.optionsOpen,
    section: tab.section,
    view: tab.view,
    jsonMode: tab.jsonMode,
    pageSize: tab.pageSize as SessionCollectionTab['pageSize'],
    pipeline: {
      mode: tab.pipeline.mode,
      stages: tab.pipeline.stages.map(({ operator, body, enabled }) => ({
        operator,
        body,
        enabled,
      })),
      raw: tab.pipeline.raw,
      sampleInput: tab.pipeline.sampleInput,
    },
  };
}

type KeptTab = Exclude<OpenTab, { kind: 'compare' }>;

/** Compare tabs show results, which a session never keeps. */
const isKept = (tab: OpenTab): tab is KeptTab => tab.kind !== 'compare';

function sessionTab(tab: KeptTab, drafts: ShellDrafts): SessionTab {
  switch (tab.kind) {
    case 'collection':
      return collectionPart(tab);
    case 'shell':
      return {
        kind: 'shell',
        connectionId: tab.connectionId,
        database: tab.database,
        ...(tab.title && { title: tab.title }),
        draft: drafts[tab.id] ?? '',
      };
    case 'server':
      return {
        kind: 'server',
        connectionId: tab.connectionId,
        section: tab.section,
        database: tab.database,
      };
  }
}

/** The open tabs as a session keeps them; tabs beyond the limit are left out. */
export function snapshotOf(
  tabs: readonly OpenTab[],
  activeTabId: string | null,
  drafts: ShellDrafts,
): SessionSnapshot {
  const kept = tabs.filter(isKept).slice(0, SESSION_TABS_MAX);
  const active = kept.findIndex((tab) => tab.id === activeTabId);
  return {
    tabs: kept.map((tab) => sessionTab(tab, drafts)),
    activeTab: active === -1 ? null : active,
  };
}

/** The tabs a session opens, with the shells' drafts by tab id. */
export interface RestoredTabs {
  tabs: OpenTab[];
  activeTabId: string | null;
  shells: { tabId: string; connectionId: string; database: string; draft: string }[];
}

function restoredCollection(tab: SessionCollectionTab, id: string): CollectionTab {
  const { kind, pipeline, ...kept } = tab;
  return {
    ...initialQuery,
    ...kept,
    kind,
    id,
    pipeline: {
      ...emptyPipeline,
      mode: pipeline.mode,
      raw: pipeline.raw,
      sampleInput: pipeline.sampleInput,
      // Previews read from the server, so none opens by itself.
      stages: pipeline.stages.map((stage) => ({
        ...stage,
        id: crypto.randomUUID(),
        previewOpen: false,
      })),
    },
  };
}

/**
 * Opens a session's tabs again: editors as they were, with no results.
 * A server tab that appears twice is opened once; a collection's second tab
 * (a duplicate) gets an id of its own, as Duplicate gives it.
 */
export function restoreTabs(snapshot: SessionSnapshot): RestoredTabs {
  const tabs: OpenTab[] = [];
  const shells: RestoredTabs['shells'] = [];
  const ids: (string | undefined)[] = [];
  for (const tab of snapshot.tabs) {
    let opened: OpenTab;
    if (tab.kind === 'collection') {
      const key = collectionKey(tab.connectionId, tab.database, tab.collection);
      const taken = tabs.some((other) => other.id === key);
      opened = restoredCollection(tab, taken ? `${key}#${crypto.randomUUID()}` : key);
    } else if (tab.kind === 'server') {
      opened = { ...tab, id: serverTabId(tab.connectionId) };
    } else {
      opened = {
        kind: 'shell',
        id: `shell:${crypto.randomUUID()}`,
        connectionId: tab.connectionId,
        database: tab.database,
        ...(tab.title && { title: tab.title }),
      };
      shells.push({
        tabId: opened.id,
        connectionId: tab.connectionId,
        database: tab.database,
        draft: tab.draft,
      });
    }
    if (tabs.some((other) => other.id === opened.id)) {
      ids.push(opened.id);
      continue;
    }
    tabs.push(opened);
    ids.push(opened.id);
  }
  const active = snapshot.activeTab === null ? undefined : ids[snapshot.activeTab];
  return { tabs, activeTabId: active ?? null, shells };
}
