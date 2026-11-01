// SPDX-License-Identifier: GPL-3.0-or-later

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CollectionRef } from '@burrowly/shared';
import type { LibraryKind } from './library';

const libraryKey = <T>(kind: LibraryKind<T>, ref: CollectionRef) =>
  [kind.cacheKey, ref.connectionId, ref.database, ref.collection] as const;

/** A collection's history, newest first; read each time the list opens. */
export function useHistory<T>(kind: LibraryKind<T>, ref: CollectionRef, enabled: boolean) {
  return useQuery({
    queryKey: [...libraryKey(kind, ref), 'history'],
    queryFn: () => kind.historyList(ref),
    enabled,
    staleTime: 0,
    gcTime: 0,
  });
}

/** A collection's saved texts, by name. */
export function useSaved<T>(kind: LibraryKind<T>, ref: CollectionRef, enabled: boolean) {
  return useQuery({
    queryKey: [...libraryKey(kind, ref), 'saved'],
    queryFn: () => kind.savedList(ref),
    enabled,
    staleTime: 0,
  });
}

/** Deletes one history entry, or the whole history of the collection without an id. */
export function useDeleteHistory<T>(kind: LibraryKind<T>, ref: CollectionRef) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id?: string) => kind.historyDelete({ ...ref, ...(id !== undefined && { id }) }),
    onSettled: () => client.invalidateQueries({ queryKey: [...libraryKey(kind, ref), 'history'] }),
  });
}

export function useSave<T>(kind: LibraryKind<T>, ref: CollectionRef) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ name, text }: { name: string; text: T }) =>
      kind.savedSave({ ...ref, name }, text),
    onSettled: () => client.invalidateQueries({ queryKey: [...libraryKey(kind, ref), 'saved'] }),
  });
}

export function useDeleteSaved<T>(kind: LibraryKind<T>, ref: CollectionRef) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => kind.savedDelete(id),
    onSettled: () => client.invalidateQueries({ queryKey: [...libraryKey(kind, ref), 'saved'] }),
  });
}
