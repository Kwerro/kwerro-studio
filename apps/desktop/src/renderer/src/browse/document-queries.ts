// SPDX-License-Identifier: GPL-3.0-or-later

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { parseCanonical, type BsonValue } from '@burrowly/core';
import { browseKey } from './queries';
import type { CollectionTab } from './store';

export interface DocumentPage {
  documents: BsonValue[];
  hasMore: boolean;
  truncatedBySize: boolean;
}

/**
 * Runs a cancellable request: when TanStack Query aborts the query (the tab
 * moved to another page, or closed), the main process stops the operation.
 */
export async function cancellable<T>(
  signal: AbortSignal,
  run: (requestId: string) => Promise<T>,
): Promise<T> {
  const requestId = crypto.randomUUID();
  const cancel = () => void window.burrowly.browse.cancel({ requestId }).catch(() => undefined);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await run(requestId);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

/** Everything read from one collection; Refresh invalidates it. */
export const collectionQueryKey = (tab: CollectionTab) =>
  [...browseKey(tab.connectionId), 'collection', tab.database, tab.collection] as const;

/**
 * The page a tab shows, parsed once and shared by every view. The previous
 * page stays on screen while the next one loads, and pages that are no
 * longer shown are dropped from memory soon after.
 */
export function useDocumentPage(tab: CollectionTab, enabled: boolean) {
  const { connectionId, database, collection, sort, skip, pageSize } = tab;
  return useQuery({
    queryKey: [...collectionQueryKey(tab), 'page', sort, skip, pageSize] as const,
    queryFn: ({ signal }) =>
      cancellable(signal, async (requestId): Promise<DocumentPage> => {
        const page = await window.burrowly.browse.find({
          requestId,
          connectionId,
          database,
          collection,
          sort,
          skip,
          limit: pageSize,
        });
        return { ...page, documents: page.documents.map(parseCanonical) };
      }),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    gcTime: 15_000,
  });
}

export function useDocumentCount(tab: CollectionTab, enabled: boolean) {
  const { connectionId, database, collection, type } = tab;
  return useQuery({
    queryKey: [...collectionQueryKey(tab), 'count'] as const,
    queryFn: ({ signal }) =>
      cancellable(signal, (requestId) =>
        window.burrowly.browse.count({ requestId, connectionId, database, collection, type }),
      ),
    enabled,
    staleTime: 60_000,
  });
}
