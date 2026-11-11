// SPDX-License-Identifier: GPL-3.0-or-later

import type { QueryClient } from '@tanstack/react-query';
import type { CommandDescriptor } from '@burrowly/plugin-api';
import {
  COMMAND_CATEGORY_TITLES,
  COMMAND_IDS,
  COMMAND_TITLES,
  COMMANDS,
  chordLabel,
  commandKeys,
  type ListCollectionsResponse,
  type StoredConnection,
} from '@burrowly/shared';
import { browseRootKey } from '../browse/queries';
import { useBrowseUi, type OpenTab } from '../browse/store';
import { isCommandEnabled, platform, runCommand } from '../commands/registry';
import { useConnectionsUi } from '../connections/store';
import { t } from '../i18n';

/** A line in the palette: a command, or a place to go. */
export interface PaletteItem extends CommandDescriptor {
  /** Whether it can run now; others are listed, greyed out. */
  enabled: boolean;
  run(): void;
}

/** Every command the palette offers, with its key and whether it can run now. */
export function commandItems(): PaletteItem[] {
  return COMMAND_IDS.filter((id) => COMMANDS[id].palette !== false).map((id) => {
    const [chord] = commandKeys(id, platform);
    return {
      id,
      title: COMMAND_TITLES[id],
      category: COMMAND_CATEGORY_TITLES[COMMANDS[id].category],
      ...(chord && { keys: chordLabel(chord, platform) }),
      enabled: isCommandEnabled(id),
      run: () => void runCommand(id),
    };
  });
}

function tabTitle(tab: OpenTab): string {
  switch (tab.kind) {
    case 'collection':
      return `${tab.database}.${tab.collection}`;
    case 'shell':
      return t('tabs.shellName', { database: tab.database });
    case 'server':
      return t('tabs.serverName');
    case 'compare':
      return t('tabs.compareTitle', { left: tab.left, right: tab.right });
  }
}

/**
 * Places to go: open tabs, saved connections, and the collections the sidebar
 * has already listed. Nothing is fetched to build it.
 */
export function goToItems(
  queryClient: QueryClient,
  connections: StoredConnection[],
): PaletteItem[] {
  const nameOf = (id: string) =>
    connections.find((connection) => connection.profile.id === id)?.profile.name ?? '';
  const { tabs, activateTab, openTab } = useBrowseUi.getState();
  const tabItems = tabs.map((tab): PaletteItem => ({
    id: `tab:${tab.id}`,
    title: tabTitle(tab),
    category: t('palette.openTab', { connection: nameOf(tab.connectionId) }),
    enabled: true,
    run: () => activateTab(tab.id),
  }));
  const collectionItems = queryClient
    .getQueriesData<ListCollectionsResponse>({ queryKey: browseRootKey })
    .flatMap(([key, data]) => {
      const [, connectionId, kind, database] = key as [string, string, string, string?];
      if (kind !== 'collections' || !database || !data) return [];
      return data.collections.map((collection): PaletteItem => ({
        id: `collection:${connectionId}:${database}.${collection.name}`,
        title: `${database}.${collection.name}`,
        category: t('palette.collection', { connection: nameOf(connectionId) }),
        enabled: true,
        run: () =>
          openTab({ connectionId, database, collection: collection.name, type: collection.type }),
      }));
    });
  const connectionItems = connections.map(({ profile }): PaletteItem => ({
    id: `connection:${profile.id}`,
    title: profile.name,
    category: t('palette.connection'),
    enabled: true,
    run: () => useConnectionsUi.getState().select(profile.id),
  }));
  return [...tabItems, ...collectionItems, ...connectionItems];
}
