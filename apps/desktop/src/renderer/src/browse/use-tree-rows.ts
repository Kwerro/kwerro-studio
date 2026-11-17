// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo } from 'react';
import { useQueries, type UseQueryResult } from '@tanstack/react-query';
import type { ConnectionStatus, StoredConnection } from '@burrowly/shared';
import { buildFolderTree } from '../connections/folders';
import { useConnectionsUi } from '../connections/store';
import { errorMessage } from '../error-message';
import { collectionsQuery, databasesQuery } from './queries';
import { filterTree, flattenTree, isOpen, type ListState, type TreeRow } from './sidebar-tree';
import { connectionKey, databaseKey, useBrowseUi } from './store';

function listState<T, R>(result: UseQueryResult<R>, pick: (data: R) => T[]): ListState<T> {
  if (result.isError) return { status: 'error', message: errorMessage(result.error) };
  if (result.data === undefined) return { status: 'pending' };
  return { status: 'success', items: pick(result.data) };
}

/**
 * The sidebar's rows. Loads databases of expanded open connections and
 * collections of expanded databases; nothing is fetched for collapsed nodes.
 * While there is a search, every open connection's databases and all their
 * collections are loaded, so the search finds what is not expanded yet.
 */
export function useTreeRows(
  connections: StoredConnection[],
  search = '',
  /** Rows closed during this search. */
  closed?: ReadonlySet<string>,
): TreeRow[] {
  const searching = search.trim() !== '';
  const collapsedFolders = useConnectionsUi((ui) => ui.collapsedFolders);
  const states = useConnectionsUi((ui) => ui.states);
  const expanded = useBrowseUi((ui) => ui.expanded);

  const root = useMemo(() => buildFolderTree(connections), [connections]);
  const statuses = useMemo(() => {
    const byId: Record<string, ConnectionStatus> = {};
    for (const state of Object.values(states)) byId[state.id] = state.status;
    return byId;
  }, [states]);

  const openIds = connections
    .map(({ profile }) => profile.id)
    .filter(
      (id) => (searching || expanded[connectionKey(id)]) && isOpen(statuses[id] ?? 'disconnected'),
    );
  const databaseResults = useQueries({ queries: openIds.map(databasesQuery) });
  const databases = new Map(
    openIds.map((id, i) => [id, listState(databaseResults[i]!, (r) => r.databases)]),
  );

  const openDatabases = openIds.flatMap((id) => {
    const state = databases.get(id);
    if (state?.status !== 'success') return [];
    return state.items
      .filter(({ name }) => searching || expanded[databaseKey(id, name)])
      .map(({ name }) => [id, name] as const);
  });
  const collectionResults = useQueries({
    queries: openDatabases.map(([id, name]) => collectionsQuery(id, name)),
  });
  const collections = new Map(
    openDatabases.map(([id, name], i) => [
      databaseKey(id, name),
      listState(collectionResults[i]!, (r) => r.collections),
    ]),
  );

  const input = { root, collapsedFolders, expanded, statuses, databases, collections };
  return flattenTree(searching ? filterTree(input, search, closed) : input);
}
