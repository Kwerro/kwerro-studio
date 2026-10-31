// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SaveConnectionRequest } from '@burrowly/shared';
import { browseKey } from '../browse/queries';
import { useConnectionsUi } from './store';

export const connectionsQueryKey = ['connections'] as const;

export function useConnectionList() {
  return useQuery({
    queryKey: connectionsQueryKey,
    queryFn: () => window.burrowly.connections.list(),
  });
}

export function useSaveConnection() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: SaveConnectionRequest) => window.burrowly.connections.save(request),
    onSuccess: () => client.invalidateQueries({ queryKey: connectionsQueryKey }),
  });
}

export function useDeleteConnection() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => window.burrowly.connections.delete({ id }),
    onSuccess: () => client.invalidateQueries({ queryKey: connectionsQueryKey }),
  });
}

/**
 * Keeps the store's live states in step with the main process: subscribes to
 * pushed changes, then loads the states that existed before (e.g. after a
 * renderer reload). A successful connect may pin an SSH host key, so the
 * saved list is refreshed too; a closed connection drops what was read from it.
 */
export function useConnectionStateSync(): void {
  const client = useQueryClient();
  useEffect(() => {
    const { applyState } = useConnectionsUi.getState();
    let active = true;
    const unsubscribe = window.burrowly.connections.onStateChanged((state) => {
      applyState(state);
      if (state.status === 'connected') {
        void client.invalidateQueries({ queryKey: connectionsQueryKey });
      } else if (state.status === 'disconnected' || state.status === 'error') {
        // A new session may see different databases (another user, another server).
        client.removeQueries({ queryKey: browseKey(state.id) });
      }
    });
    void window.burrowly.connections.states().then((states) => {
      if (!active) return;
      const known = useConnectionsUi.getState().states;
      // A pushed event that arrived first is newer than this snapshot.
      for (const state of states) if (!known[state.id]) applyState(state);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [client]);
}

/** Which optional sign-in methods work on this computer; fixed while the app runs. */
export function useAuthSupport() {
  return useQuery({
    queryKey: ['auth-support'],
    queryFn: () => window.burrowly.connections.authSupport(),
    staleTime: Infinity,
  });
}
