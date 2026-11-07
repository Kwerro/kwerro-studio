// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';
import { useDumpUi } from './dump-store';

/**
 * Where a restore goes: a database of the connection, chosen in the dialog
 * when it is null, and one collection of the dump when one is named.
 */
export interface RestoreTarget {
  connectionId: string;
  database: string | null;
  collection: string | null;
}

interface RestoreUi {
  /** A restore to set up, while the dialog shows the choices. */
  target: RestoreTarget | null;
  open: (target: RestoreTarget) => void;
  close: () => void;
}

export const useRestoreUi = create<RestoreUi>((set) => ({
  target: null,
  open: (target) => {
    // One dialog at the foot of the sidebar at a time.
    useDumpUi.getState().close();
    set({ target });
  },
  close: () => set({ target: null }),
}));
