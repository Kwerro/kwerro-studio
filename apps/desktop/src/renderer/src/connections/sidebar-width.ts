// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';

/** The sidebar's width at first, in pixels (Tailwind's w-72). */
export const DEFAULT_SIDEBAR_WIDTH = 288;
export const MIN_SIDEBAR_WIDTH = 200;
/** At most this much of the window, and never more than MAX_SIDEBAR_WIDTH. */
const MAX_SIDEBAR_SHARE = 0.6;
const MAX_SIDEBAR_WIDTH = 640;

/** The widest the sidebar may be in a window this wide. */
export function largestSidebarWidth(windowWidth: number): number {
  return Math.max(
    MIN_SIDEBAR_WIDTH,
    Math.min(MAX_SIDEBAR_WIDTH, Math.round(windowWidth * MAX_SIDEBAR_SHARE)),
  );
}

/** A width within the limits for a window this wide. */
export function clampSidebarWidth(width: number, windowWidth: number): number {
  return Math.round(Math.min(largestSidebarWidth(windowWidth), Math.max(MIN_SIDEBAR_WIDTH, width)));
}

/** The sidebar's width as last dragged, while the app runs. */
export const useSidebarWidth = create<{ width: number }>(() => ({
  width: DEFAULT_SIDEBAR_WIDTH,
}));
