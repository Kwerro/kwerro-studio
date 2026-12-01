// SPDX-License-Identifier: GPL-3.0-or-later

import {
  SESSION_TABS_MAX,
  type SessionCollectionTab,
  type SessionSnapshot,
  type SessionTab,
  type SessionTabGroup,
} from '@kwerro/shared';
import { emptyPipeline } from '../aggregate/pipeline-state';
import {
  collectionKey,
  initialQuery,
  serverTabId,
  type CollectionTab,
  type OpenTab,
} from '../browse/store';
import { groupedOrder, type TabGroup, type TabGroupsState } from '../browse/tab-groups';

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

const noGroups: TabGroupsState = { groups: [], members: {} };

/** The open tabs as a session keeps them, with their groups; tabs beyond the limit are left out. */
export function snapshotOf(
  tabs: readonly OpenTab[],
  activeTabId: string | null,
  drafts: ShellDrafts,
  tabGroups: TabGroupsState = noGroups,
): SessionSnapshot {
  const kept = tabs.filter(isKept).slice(0, SESSION_TABS_MAX);
  const active = kept.findIndex((tab) => tab.id === activeTabId);
  // Only groups a kept tab is in, in the order their tabs come.
  const used: TabGroup[] = [];
  const groupIndex = (tab: KeptTab): number | undefined => {
    const group = tabGroups.groups.find((candidate) => candidate.id === tabGroups.members[tab.id]);
    if (!group) return undefined;
    if (!used.includes(group)) used.push(group);
    return used.indexOf(group);
  };
  const sessionTabs = kept.map((tab) => {
    const group = groupIndex(tab);
    return { ...sessionTab(tab, drafts), ...(group !== undefined && { group }) };
  });
  return {
    tabs: sessionTabs,
    activeTab: active === -1 ? null : active,
    ...(used.length > 0 && {
      groups: used.map(({ name, color, collapsed }): SessionTabGroup => ({
        name,
        color,
        collapsed,
      })),
    }),
  };
}

/** The tabs a session opens, with the shells' drafts by tab id. */
export interface RestoredTabs {
  tabs: OpenTab[];
  activeTabId: string | null;
  shells: { tabId: string; connectionId: string; database: string; draft: string }[];
  /** The tabs' groups, with fresh ids; only groups that have a tab. */
  tabGroups: TabGroupsState;
}

function restoredCollection(tab: SessionCollectionTab, id: string): CollectionTab {
  const { kind, pipeline, group: _group, ...kept } = tab;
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
  /** Each opened tab's group, by index into the snapshot's groups. */
  const grouped = new Map<string, number>();
  for (const tab of snapshot.tabs) {
    let opened: OpenTab;
    if (tab.kind === 'collection') {
      const key = collectionKey(tab.connectionId, tab.database, tab.collection);
      const taken = tabs.some((other) => other.id === key);
      opened = restoredCollection(tab, taken ? `${key}#${crypto.randomUUID()}` : key);
    } else if (tab.kind === 'server') {
      const { group: _group, ...server } = tab;
      opened = { ...server, id: serverTabId(tab.connectionId) };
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
    if (tab.group !== undefined) grouped.set(opened.id, tab.group);
  }
  const active = snapshot.activeTab === null ? undefined : ids[snapshot.activeTab];
  return {
    tabs: groupedOrder(tabs, memberIndexes(grouped)),
    activeTabId: active ?? null,
    shells,
    tabGroups: restoredGroups(snapshot.groups ?? [], grouped),
  };
}

/** The group index of each tab, as strings, so tabs can be put in group order. */
function memberIndexes(grouped: ReadonlyMap<string, number>): Record<string, string> {
  return Object.fromEntries([...grouped].map(([tabId, index]) => [tabId, String(index)]));
}

/** The kept groups with fresh ids; a group no tab is in is not opened. */
function restoredGroups(
  kept: readonly SessionTabGroup[],
  grouped: ReadonlyMap<string, number>,
): TabGroupsState {
  const ids = kept.map(() => crypto.randomUUID());
  const members: Record<string, string> = {};
  for (const [tabId, index] of grouped) {
    const id = ids[index];
    if (id !== undefined) members[tabId] = id;
  }
  const used = new Set(Object.values(members));
  const groups = kept
    .map((group, index): TabGroup => ({ ...group, id: ids[index] ?? '' }))
    .filter((group) => used.has(group.id));
  return { groups, members };
}
