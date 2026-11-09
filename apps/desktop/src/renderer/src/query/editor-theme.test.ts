// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { DARK_EDITOR_THEME, LIGHT_EDITOR_THEME, editorTheme } from './editor-theme';

describe('editorTheme', () => {
  it("uses Burrowly's themes for light and dark", () => {
    expect(editorTheme({ dark: false, forcedColors: false })).toEqual({
      name: LIGHT_EDITOR_THEME,
      own: true,
    });
    expect(editorTheme({ dark: true, forcedColors: false })).toEqual({
      name: DARK_EDITOR_THEME,
      own: true,
    });
  });

  it("uses Monaco's high-contrast themes under forced colours", () => {
    expect(editorTheme({ dark: false, forcedColors: true })).toEqual({
      name: 'hc-light',
      own: false,
    });
    expect(editorTheme({ dark: true, forcedColors: true })).toEqual({
      name: 'hc-black',
      own: false,
    });
  });
});
