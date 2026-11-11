// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';
import { useDrafts } from '../edit/drafts';

/** A session a dialog acts on. */
export interface SessionRef {
  id: string;
  name: string;
}

interface SessionDialogs {
  /** The picker; `startUp` when it is the first thing shown (closing it starts a new session). */
  picker: { startUp: boolean } | null;
  renaming: SessionRef | null;
  deleting: SessionRef | null;
  /** A change of session waiting while the user decides about unsaved document changes. */
  leaving: (() => void) | null;
  showPicker: (startUp?: boolean) => void;
  closePicker: () => void;
  rename: (session: SessionRef | null) => void;
  confirmDelete: (session: SessionRef | null) => void;
  setLeaving: (action: (() => void) | null) => void;
}

export const useSessionDialogs = create<SessionDialogs>()((set) => ({
  picker: null,
  renaming: null,
  deleting: null,
  leaving: null,
  showPicker: (startUp = false) => set({ picker: { startUp } }),
  closePicker: () => set({ picker: null }),
  rename: (renaming) => set({ renaming }),
  confirmDelete: (deleting) => set({ deleting }),
  setLeaving: (leaving) => set({ leaving }),
}));

const hasUnsavedEdits = (): boolean =>
  Object.values(useDrafts.getState().byTab).some((drafts) => drafts.length > 0);

/**
 * Runs a change of session, first asking when tabs hold document changes
 * not yet saved: those tabs close, and their changes would be lost.
 */
export function leaveSession(action: () => void): void {
  if (hasUnsavedEdits()) useSessionDialogs.getState().setLeaving(action);
  else action();
}

/** The user chose to lose the unsaved changes: forget them, then change session. */
export function confirmLeaving(): void {
  const action = useSessionDialogs.getState().leaving;
  useSessionDialogs.getState().setLeaving(null);
  if (!action) return;
  useDrafts.setState({ byTab: {} });
  action();
}
