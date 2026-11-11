// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';
import type { ConnectionState } from '@burrowly/shared';

/** Whether a connection is usable now (its tabs show their contents). */
export const isConnectionOpen = (status: ConnectionState['status'] | undefined): boolean =>
  status === 'connected' || status === 'reconnecting';

/**
 * Connects the connections the user ticked, all at once. Each one's state
 * reaches its tabs through the usual state events: a connection that needs
 * a password shows the prompt in its tabs; nothing is asked in a dialog.
 */
export function connectAll(connectionIds: readonly string[]): void {
  for (const id of connectionIds) {
    void window.burrowly.connections.connect({ id }).catch(() => undefined);
  }
}

interface ReconnectOffer {
  offered: boolean;
  set: (offered: boolean) => void;
}

/** Whether the bar offering to connect the session's connections is shown. */
export const useReconnectOffer = create<ReconnectOffer>()((set) => ({
  offered: false,
  set: (offered) => set({ offered }),
}));

/** After the last session reopened by itself: offer to connect what its tabs use. */
export function offerReconnect(): void {
  useReconnectOffer.getState().set(true);
}
