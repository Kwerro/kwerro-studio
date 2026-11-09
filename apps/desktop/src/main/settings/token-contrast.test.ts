// SPDX-License-Identifier: GPL-3.0-or-later

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Contrast of the design tokens in packages/ui/src/tokens.css (read here, in
 * main's tests, because packages/ui has no Node.js access), measured with WCAG 2.2's formula: text 4.5:1
 * (1.4.3), the edges of controls and the focus ring 3:1 (1.4.11), in every
 * theme and contrast setting.
 */

const css = readFileSync(
  join(__dirname, '../../../../../packages/ui/src/tokens.css'),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, '');

/** The colour tokens of the first block whose selector or query matches `opening`. */
function block(opening: RegExp): Record<string, string> {
  const start = css.search(opening);
  if (start < 0) throw new Error(`No block ${opening}`);
  let depth = 0;
  let end = start;
  for (let at = css.indexOf('{', start); at < css.length; at += 1) {
    if (css[at] === '{') depth += 1;
    else if (css[at] === '}' && --depth === 0) {
      end = at;
      break;
    }
  }
  const body = css.slice(start, end);
  return Object.fromEntries(
    [...body.matchAll(/--bw-color-([\w-]+):\s*(#[0-9a-f]{6});/gi)].map((m) => [m[1]!, m[2]!]),
  );
}

const light = block(/^:root \{/m);
const dark = { ...light, ...block(/@media \(prefers-color-scheme: dark\)/) };
const themes: Record<string, Record<string, string>> = {
  light,
  dark,
  'light, more contrast': { ...light, ...block(/@media \(prefers-contrast: more\) \{/) },
  'dark, more contrast': {
    ...dark,
    ...block(/@media \(prefers-contrast: more\) and \(prefers-color-scheme: dark\)/),
  },
};

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
}

const BACKGROUNDS = ['bg', 'surface', 'sidebar', 'hover'];
/** Where controls sit: `hover` only highlights rows. */
const CONTROL_BACKGROUNDS = ['bg', 'surface', 'sidebar'];
const TEXT = [
  'text',
  'text-muted',
  'primary',
  'primary-hover',
  'accent-text',
  'danger',
  'warning',
  'success',
];

const pairs: Array<[foreground: string, background: string, minimum: number]> = [
  ...TEXT.flatMap((fg) => BACKGROUNDS.map((bg): [string, string, number] => [fg, bg, 4.5])),
  ['on-primary', 'primary', 4.5],
  ['on-primary', 'primary-hover', 4.5],
  ['danger', 'danger-soft', 4.5],
  ['text', 'danger-soft', 4.5],
  ['warning', 'warning-soft', 4.5],
  ['text', 'warning-soft', 4.5],
  ...CONTROL_BACKGROUNDS.map((bg): [string, string, number] => ['control-border', bg, 3]),
  ...BACKGROUNDS.map((bg): [string, string, number] => ['focus', bg, 3]),
];

describe('design token contrast', () => {
  for (const [name, theme] of Object.entries(themes)) {
    it.each(pairs)(`${name}: %s on %s reaches %s:1`, (fg, bg, minimum) => {
      expect(theme[fg], fg).toBeDefined();
      expect(theme[bg], bg).toBeDefined();
      expect(contrast(theme[fg]!, theme[bg]!)).toBeGreaterThanOrEqual(minimum);
    });
  }

  it('measures as WCAG does', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
  });
});
