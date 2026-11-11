// SPDX-License-Identifier: GPL-3.0-or-later

import { t } from '../i18n';
import { openShell, setDraft, useShells } from '../shell/shell-store';
import {
  collectionKey,
  initialQuery,
  useBrowseUi,
  type CollectionTab,
  type OpenTab,
} from './store';

/** Tabs that can be duplicated: what they hold is typed, not read from a server. */
export const canDuplicate = (tab: OpenTab): boolean =>
  tab.kind === 'collection' || tab.kind === 'shell';

/** A tab's name without a title of its own: the collection, or the shell's database. */
export function baseTabName(tab: OpenTab): string {
  switch (tab.kind) {
    case 'collection':
      return tab.collection;
    case 'shell':
      return t('tabs.shellName', { database: tab.database });
    case 'server':
      return t('tabs.serverName');
    case 'compare':
      return t('tabs.compareName');
  }
}

/** What a tab is called in the strip: its own title, or its base name. */
export const tabTitle = (tab: OpenTab): string =>
  (tab.kind === 'collection' || tab.kind === 'shell') && tab.title ? tab.title : baseTabName(tab);

/**
 * The name of a duplicate of `base`: "orders (duplicate)", then
 * "orders (duplicate 2)" and so on, the lowest number no open tab has.
 */
export function duplicateName(base: string, taken: ReadonlySet<string>): string {
  const first = t('tabs.duplicateName', { name: base });
  if (!taken.has(first)) return first;
  for (let number = 2; ; number += 1) {
    const name = t('tabs.duplicateNameNumbered', { name: base, number: String(number) });
    if (!taken.has(name)) return name;
  }
}

/**
 * A copy of a collection tab: the same editors, query, page and view, with
 * no results (they are the original's). Pipeline stages get new ids, and no
 * preview opens by itself.
 */
export function copyOfCollectionTab(tab: CollectionTab, title: string): CollectionTab {
  return {
    ...tab,
    id: `${collectionKey(tab.connectionId, tab.database, tab.collection)}#${crypto.randomUUID()}`,
    title,
    results: initialQuery.results,
    activeResult: initialQuery.activeResult,
    resultSource: initialQuery.resultSource,
    record: initialQuery.record,
    runId: initialQuery.runId,
    pipeline: {
      ...tab.pipeline,
      stages: tab.pipeline.stages.map((stage) => ({
        ...stage,
        id: crypto.randomUUID(),
        previewOpen: false,
      })),
    },
  };
}

/** Opens a copy of a tab right after it and shows it; returns the new tab's id. */
export function duplicateTab(id: string): string | null {
  const { tabs, placeAfter, setTitle } = useBrowseUi.getState();
  const tab = tabs.find((other) => other.id === id);
  if (!tab || !canDuplicate(tab)) return null;
  const title = duplicateName(baseTabName(tab), new Set(tabs.map(tabTitle)));
  if (tab.kind === 'collection') {
    const copy = copyOfCollectionTab(tab, title);
    useBrowseUi.setState((ui) => ({ tabs: [...ui.tabs, copy] }));
    placeAfter(copy.id, tab.id);
    return copy.id;
  }
  if (tab.kind !== 'shell') return null;
  const draft = useShells.getState().sessions[tab.id]?.draft ?? '';
  const copyId = openShell({ connectionId: tab.connectionId, database: tab.database });
  if (draft) setDraft(copyId, draft);
  setTitle(copyId, title);
  placeAfter(copyId, tab.id);
  return copyId;
}
