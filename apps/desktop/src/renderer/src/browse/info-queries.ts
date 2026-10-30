// SPDX-License-Identifier: GPL-3.0-or-later

import { useQuery } from '@tanstack/react-query';
import { cancellable, collectionQueryKey } from './document-queries';
import type { CollectionTab } from './store';

/*
 * Statistics, indexes and options of a collection. They live under the
 * collection's query key, so the tab's Refresh reloads them with the
 * documents, and each loads (and fails) on its own.
 */

const STALE_MS = 60_000;

export function useCollectionStats(tab: CollectionTab, enabled: boolean) {
  const { connectionId, database, collection } = tab;
  return useQuery({
    queryKey: [...collectionQueryKey(tab), 'stats'] as const,
    queryFn: ({ signal }) =>
      cancellable(signal, (requestId) =>
        window.burrowly.browse.collectionStats({ requestId, connectionId, database, collection }),
      ),
    enabled,
    staleTime: STALE_MS,
  });
}

export function useIndexes(tab: CollectionTab, enabled: boolean) {
  const { connectionId, database, collection } = tab;
  return useQuery({
    queryKey: [...collectionQueryKey(tab), 'indexes'] as const,
    queryFn: () => window.burrowly.browse.listIndexes({ connectionId, database, collection }),
    enabled,
    staleTime: STALE_MS,
  });
}

export function useCollectionOptions(tab: CollectionTab, enabled: boolean) {
  const { connectionId, database, collection } = tab;
  return useQuery({
    queryKey: [...collectionQueryKey(tab), 'options'] as const,
    queryFn: () => window.burrowly.browse.collectionOptions({ connectionId, database, collection }),
    enabled,
    staleTime: STALE_MS,
  });
}
