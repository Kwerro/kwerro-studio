// SPDX-License-Identifier: GPL-3.0-or-later

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { indexBuilds } from '@burrowly/core';
import type { CurrentOpsResponse } from '@burrowly/shared';
import { cancellable, collectionQueryKey } from './document-queries';
import type { CollectionTab } from './store';

/** Polled every second while a build runs, else every 10 s to notice builds started elsewhere. */
const BUSY_MS = 1_000;
const IDLE_MS = 10_000;

/**
 * The index builds running on the tab's collection, from `$currentOp`. When
 * the last one ends, the tab's indexes are read again.
 */
export function useIndexBuilds(tab: CollectionTab, busy: boolean) {
  const queryClient = useQueryClient();
  const key = [...collectionQueryKey(tab), 'builds'] as const;
  const count = (data: CurrentOpsResponse | undefined) =>
    data ? indexBuilds(data.operations).length : 0;
  return useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const before = count(queryClient.getQueryData<CurrentOpsResponse>(key));
      const response = await cancellable(signal, (requestId) =>
        window.burrowly.ops.current({
          requestId,
          connectionId: tab.connectionId,
          filter: { indexBuildsOn: { database: tab.database, collection: tab.collection } },
        }),
      );
      if (before > 0 && count(response) === 0) {
        void queryClient.invalidateQueries({ queryKey: [...collectionQueryKey(tab), 'indexes'] });
      }
      return response;
    },
    select: (data) => indexBuilds(data.operations),
    refetchInterval: (query) => (busy || count(query.state.data) > 0 ? BUSY_MS : IDLE_MS),
    refetchIntervalInBackground: false,
    retry: false,
  });
}
