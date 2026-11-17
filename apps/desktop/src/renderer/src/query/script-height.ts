// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';

/**
 * The script editor's height as last dragged, for every tab, while the app
 * runs; null grows it with its text.
 */
export const useScriptHeight = create<{ height: number | null }>(() => ({ height: null }));
