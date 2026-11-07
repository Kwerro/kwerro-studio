// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';

/** What the dump dialog is for: a database, or one collection of it. */
export interface DumpTarget {
  connectionId: string;
  database: string;
  collection: string | null;
}

interface DumpUi {
  /** A dump to set up, while the dialog shows the choices. */
  target: DumpTarget | null;
  /** The job the dialog shows. */
  jobId: string | null;
  open: (target: DumpTarget) => void;
  show: (jobId: string) => void;
  close: () => void;
}

export const useDumpUi = create<DumpUi>((set) => ({
  target: null,
  jobId: null,
  open: (target) => set({ target, jobId: null }),
  show: (jobId) => set({ jobId }),
  close: () => set({ target: null, jobId: null }),
}));
