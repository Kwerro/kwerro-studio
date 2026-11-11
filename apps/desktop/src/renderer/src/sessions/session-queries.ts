// SPDX-License-Identifier: GPL-3.0-or-later

import { useQuery } from '@tanstack/react-query';

export const sessionsKey = ['sessions'] as const;

/** Lists the sessions kept; refreshed whenever one is created, renamed, opened or deleted. */
export function useSessionList(enabled = true) {
  return useQuery({
    queryKey: sessionsKey,
    queryFn: () => window.burrowly.sessions.list(),
    enabled,
    // Asked again each time it is shown: autosave changes it all the time.
    staleTime: 0,
  });
}
