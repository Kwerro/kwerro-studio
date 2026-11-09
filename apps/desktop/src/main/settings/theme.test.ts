// SPDX-License-Identifier: GPL-3.0-or-later

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WINDOW_BACKGROUNDS, windowBackground } from './theme';

const tokens = readFileSync(
  join(__dirname, '../../../../../packages/ui/src/tokens.css'),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, '');

/** Every value `--bw-color-bg` takes in tokens.css, in order: light first, then dark. */
const backgrounds = [...tokens.matchAll(/--bw-color-bg:\s*([^;]+);/g)].map((match) =>
  match[1]!.trim(),
);

describe('windowBackground', () => {
  it('matches the page background of each theme', () => {
    expect(backgrounds[0]).toBe(WINDOW_BACKGROUNDS.light);
    expect(backgrounds.slice(1).every((value) => value === WINDOW_BACKGROUNDS.dark)).toBe(true);
    expect(backgrounds.length).toBeGreaterThan(1);
  });

  it('picks the dark background only for dark colours', () => {
    expect(windowBackground(true)).toBe(WINDOW_BACKGROUNDS.dark);
    expect(windowBackground(false)).toBe(WINDOW_BACKGROUNDS.light);
  });
});
