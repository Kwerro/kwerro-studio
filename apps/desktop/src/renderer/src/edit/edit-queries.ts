// SPDX-License-Identifier: GPL-3.0-or-later

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { parseQueryDocument } from '@burrowly/core';
import { collectionQueryKey, shownTarget } from '../browse/document-queries';
import type { CollectionTab } from '../browse/store';
import { useConnectionList } from '../connections/queries';
import { editability, type Editability } from './editability';

/** Server facts change rarely; the tab's Refresh reloads them with the documents. */
const STALE_MS = 60_000;

function useEditTarget(tab: CollectionTab, enabled: boolean) {
  const { connectionId, database, collection } = tab;
  return useQuery({
    queryKey: [...collectionQueryKey(tab), 'edit-target'] as const,
    queryFn: () => window.burrowly.edit.targetInfo({ connectionId, database, collection }),
    enabled,
    staleTime: STALE_MS,
  });
}

function hasFields(text: string): boolean {
  const parsed = parseQueryDocument(text);
  return !parsed.ok || parsed.value.fields.length > 0;
}

function useReadOnly(connectionId: string): boolean {
  const profile = useConnectionList().data?.connections.find(
    (entry) => entry.profile.id === connectionId,
  )?.profile;
  return profile?.readOnly ?? true;
}

/** The shard key of the shown result's collection: empty if unsharded, null if unknown. */
export function useShardKey(tab: CollectionTab): string[] | null {
  const readOnly = useReadOnly(tab.connectionId);
  return useEditTarget(shownTarget(tab), !readOnly).data?.shardKey ?? null;
}

/**
 * Which edit actions the tab's shown result allows, and why the others are
 * off. A connection whose profile is not loaded yet counts as read-only.
 */
export function useEditability(tab: CollectionTab): Editability {
  const shown = shownTarget(tab);
  const readOnly = useReadOnly(tab.connectionId);
  const target = useEditTarget(shown, !readOnly).data;
  const { projection, skip, limit } = tab.applied;
  return useMemo(
    () =>
      editability({
        readOnly,
        target,
        projected: hasFields(projection),
        bounded: skip > 0 || limit > 0,
      }),
    [readOnly, target, projection, skip, limit],
  );
}
