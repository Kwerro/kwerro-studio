// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';

export type PaletteMode = 'commands' | 'goTo';

/** Whether the palette is open, and on what. */
export const usePalette = create<{
  mode: PaletteMode | null;
  show: (mode: PaletteMode | null) => void;
}>()((set) => ({ mode: null, show: (mode) => set({ mode }) }));
