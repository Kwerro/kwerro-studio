// SPDX-License-Identifier: GPL-3.0-or-later

import { useQuery } from '@tanstack/react-query';
import { cancellable, collectionQueryKey } from '../browse/document-queries';
import type { CollectionTab } from '../browse/store';

/**
 * Field names and types sampled from a tab's collection, for autocomplete.
 * Fetched once the query editor is first used; kept for 5 minutes, and
 * fetched again by Refresh. Leaving the tab cancels a sample in progress.
 */
export function useSchema(tab: CollectionTab, enabled: boolean) {
  const { connectionId, database, collection } = tab;
  return useQuery({
    queryKey: [...collectionQueryKey(tab), 'schema'] as const,
    queryFn: ({ signal }) =>
      cancellable(signal, (requestId) =>
        window.burrowly.query.sampleSchema({ requestId, connectionId, database, collection }),
      ),
    enabled,
    staleTime: 5 * 60_000,
    gcTime: 10 * 60_000,
    // A failed sample falls back to the page on screen; no need to try again at once.
    retry: false,
  });
}
