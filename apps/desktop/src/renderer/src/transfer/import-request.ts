// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';

interface ImportRequest {
  /** A collection tab asked to show its import dialog as it opens; null when none is. */
  tabId: string | null;
  request: (tabId: string) => void;
  clear: () => void;
}

/**
 * Opens a tab's import dialog from outside the tab: the tree's "Import into
 * a new collection…" opens the tab of a collection that does not exist yet,
 * which then shows its dialog, and owns the import as for any other.
 */
export const useImportRequest = create<ImportRequest>((set) => ({
  tabId: null,
  request: (tabId) => set({ tabId }),
  clear: () => set({ tabId: null }),
}));
