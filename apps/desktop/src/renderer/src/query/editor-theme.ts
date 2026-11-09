// SPDX-License-Identifier: GPL-3.0-or-later

export const LIGHT_EDITOR_THEME = 'burrowly-light';
export const DARK_EDITOR_THEME = 'burrowly-dark';

/**
 * The editors' theme. Under forced colours (Windows contrast themes) Monaco's
 * own high-contrast themes apply, as the system's colours replace ours;
 * otherwise Burrowly's, built from the tokens.
 */
export function editorTheme({ dark, forcedColors }: { dark: boolean; forcedColors: boolean }): {
  name: string;
  /** Whether the theme is Burrowly's and must be defined from the tokens first. */
  own: boolean;
} {
  if (forcedColors) return { name: dark ? 'hc-black' : 'hc-light', own: false };
  return { name: dark ? DARK_EDITOR_THEME : LIGHT_EDITOR_THEME, own: true };
}
