// SPDX-License-Identifier: GPL-3.0-or-later

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CollectionRef, SaveQueryRequest } from '@burrowly/shared';

const libraryKey = ({ connectionId, database, collection }: CollectionRef) =>
  ['queries', connectionId, database, collection] as const;

/** A collection's query history, newest first; read each time the list opens. */
export function useHistory(ref: CollectionRef, enabled: boolean) {
  return useQuery({
    queryKey: [...libraryKey(ref), 'history'],
    queryFn: () => window.burrowly.query.historyList(ref),
    enabled,
    staleTime: 0,
    gcTime: 0,
  });
}

/** A collection's saved queries, by name. */
export function useSavedQueries(ref: CollectionRef, enabled: boolean) {
  return useQuery({
    queryKey: [...libraryKey(ref), 'saved'],
    queryFn: () => window.burrowly.query.savedList(ref),
    enabled,
    staleTime: 0,
  });
}

/** Deletes one history entry, or the whole history of the collection without an id. */
export function useDeleteHistory(ref: CollectionRef) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id?: string) =>
      window.burrowly.query.historyDelete({ ...ref, ...(id !== undefined && { id }) }),
    onSettled: () => client.invalidateQueries({ queryKey: [...libraryKey(ref), 'history'] }),
  });
}

export function useSaveQuery(ref: CollectionRef) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: Omit<SaveQueryRequest, keyof CollectionRef>) =>
      window.burrowly.query.savedSave({ ...ref, ...request }),
    onSettled: () => client.invalidateQueries({ queryKey: [...libraryKey(ref), 'saved'] }),
  });
}

export function useDeleteSavedQuery(ref: CollectionRef) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => window.burrowly.query.savedDelete({ id }),
    onSettled: () => client.invalidateQueries({ queryKey: [...libraryKey(ref), 'saved'] }),
  });
}
