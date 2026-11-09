// SPDX-License-Identifier: GPL-3.0-or-later

/** `--bw-color-bg` of each theme in packages/ui/src/tokens.css; a test keeps them equal. */
export const WINDOW_BACKGROUNDS = { light: '#f7f7fb', dark: '#14131f' } as const;

/** A window's background before its page paints, so a dark theme never flashes white. */
export function windowBackground(dark: boolean): string {
  return dark ? WINDOW_BACKGROUNDS.dark : WINDOW_BACKGROUNDS.light;
}
