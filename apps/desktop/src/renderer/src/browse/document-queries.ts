// SPDX-License-Identifier: GPL-3.0-or-later

import { keepPreviousData, queryOptions, useQueries, useQuery } from '@tanstack/react-query';
import { parseCanonical, type BsonValue } from '@burrowly/core';
import { countQuery, findQuery } from '../query/query-state';
import { hasMoreInWindow, pageWindow } from './page-state';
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
 * The tab as its shown result reads it: a script's query may read another
 * collection of the tab's database than the tab's own.
 */
export function shownTarget(tab: CollectionTab): CollectionTab {
  return tab.resultSource ? { ...tab, ...tab.resultSource } : tab;
}

/** The documents and the count a collection's queries fetch; Stop cancels them. */
export const resultsQueryKeys = (tab: CollectionTab) =>
  [
    [...collectionQueryKey(tab), 'page'],
    [...collectionQueryKey(tab), 'count'],
  ] as const;

/** How a page of a tab's documents is fetched, cached and cancelled. */
function documentPageOptions(tab: CollectionTab) {
  const { connectionId, database, collection, sort, applied } = tab;
  const range = pageWindow(tab);
  const query = findQuery(applied);
  // The first page of a run tells main to keep the query in history once it is read.
  const recordHistory = tab.skip === 0 ? tab.record : null;
  return queryOptions({
    queryKey: [...collectionQueryKey(tab), 'page', tab.runId, query ?? null, sort, range] as const,
    queryFn: ({ signal }) =>
      cancellable(signal, async (requestId): Promise<DocumentPage> => {
        const page = await window.burrowly.browse.find({
          requestId,
          connectionId,
          database,
          collection,
          sort,
          ...range,
          ...(query && { query }),
          ...(recordHistory && { recordHistory }),
        });
        const documents = page.documents.map(parseCanonical);
        return {
          ...page,
          documents,
          hasMore: hasMoreInWindow(tab, documents.length, page.hasMore),
        };
      }),
    staleTime: Infinity,
    gcTime: 15_000,
  });
}

/**
 * The page a tab shows, parsed once and shared by every view. The previous
 * page stays on screen while the next one loads, and pages that are no
 * longer shown are dropped from memory soon after.
 */
export function useDocumentPage(tab: CollectionTab, enabled: boolean) {
  return useQuery({
    ...documentPageOptions(shownTarget(tab)),
    enabled,
    placeholderData: keepPreviousData,
  });
}

/**
 * The first page of every result of a script run of several queries, so
 * all of them run at once, and switching between them shows each at once.
 * The one on screen shares its cache entry with `useDocumentPage`.
 */
export function useResultPages(tab: CollectionTab) {
  return useQueries({
    queries: tab.results.map((view, index) => ({
      ...documentPageOptions(index === tab.activeResult ? shownTarget(tab) : { ...tab, ...view }),
      // Statements other than plain finds run through script:run instead.
      enabled: view.run === 'find',
    })),
  });
}

export function useDocumentCount(tab: CollectionTab, enabled: boolean) {
  const shown = shownTarget(tab);
  const { connectionId, database, collection, type } = shown;
  const query = countQuery(tab.applied);
  return useQuery({
    queryKey: [...collectionQueryKey(shown), 'count', tab.runId, query ?? null] as const,
    queryFn: ({ signal }) =>
      cancellable(signal, (requestId) =>
        window.burrowly.browse.count({
          requestId,
          connectionId,
          database,
          collection,
          type,
          ...(query && { query }),
        }),
      ),
    enabled,
    staleTime: 60_000,
  });
}
