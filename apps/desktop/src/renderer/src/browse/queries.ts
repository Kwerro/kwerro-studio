// SPDX-License-Identifier: GPL-3.0-or-later

/** Everything read from servers; the sidebar's Refresh invalidates it all. */
export const browseRootKey = ['browse'] as const;

/** Everything read from one connection lives under this key, so it can be dropped on disconnect. */
export const browseKey = (connectionId: string) => [...browseRootKey, connectionId] as const;

export const databasesQuery = (connectionId: string) => ({
  queryKey: [...browseKey(connectionId), 'databases'] as const,
  queryFn: () => window.burrowly.browse.listDatabases({ connectionId }),
  // Refreshed on request; the tree should not jump while the user reads it.
  staleTime: Infinity,
});

export const collectionsQuery = (connectionId: string, database: string) => ({
  queryKey: [...browseKey(connectionId), 'collections', database] as const,
  queryFn: () => window.burrowly.browse.listCollections({ connectionId, database }),
  staleTime: Infinity,
});
