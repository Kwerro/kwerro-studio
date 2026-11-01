// SPDX-License-Identifier: GPL-3.0-or-later

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { parseCanonical } from '@burrowly/core';
import { cancellable, collectionQueryKey, type DocumentPage } from '../browse/document-queries';
import type { CollectionTab } from '../browse/store';

/** Everything a tab's pipeline runs read; Stop cancels them. */
export const pipelineRunKeys = (tab: CollectionTab) =>
  [
    [...collectionQueryKey(tab), 'pipeline-run'],
    [...collectionQueryKey(tab), 'pipeline-count'],
  ] as const;

/**
 * The page of the tab's last run on show. The previous page stays on
 * screen while the next one loads; a page no longer shown is cancelled.
 */
export function usePipelinePage(tab: CollectionTab) {
  const { run, pageSize } = tab.pipeline;
  const { connectionId, database, collection } = tab;
  return useQuery({
    queryKey: [
      ...pipelineRunKeys(tab)[0],
      run?.id ?? 0,
      run?.pipeline ?? null,
      run?.skip ?? 0,
      pageSize,
    ] as const,
    queryFn: ({ signal }) =>
      cancellable(signal, async (requestId): Promise<DocumentPage> => {
        const page = await window.burrowly.aggregate.run({
          requestId,
          connectionId,
          database,
          collection,
          pipeline: run?.pipeline ?? '[]',
          skip: run?.skip ?? 0,
          limit: pageSize,
          // The first page of a run tells main to keep the pipeline in history once it is read.
          ...(run?.skip === 0 && run.record.trim() !== '[]' && { recordHistory: run.record }),
        });
        return { ...page, documents: page.documents.map(parseCanonical) };
      }),
    enabled: run !== null,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    gcTime: 15_000,
    retry: false,
  });
}

/** How many documents the last run outputs; null when counting took too long. */
export function usePipelineCount(tab: CollectionTab) {
  const { run } = tab.pipeline;
  const { connectionId, database, collection } = tab;
  return useQuery({
    queryKey: [...pipelineRunKeys(tab)[1], run?.id ?? 0, run?.pipeline ?? null] as const,
    queryFn: ({ signal }) =>
      cancellable(signal, (requestId) =>
        window.burrowly.aggregate.count({
          requestId,
          connectionId,
          database,
          collection,
          pipeline: run?.pipeline ?? '[]',
        }),
      ),
    enabled: run !== null,
    staleTime: 60_000,
    retry: false,
  });
}
