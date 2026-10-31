// SPDX-License-Identifier: GPL-3.0-or-later

import type { Sort } from '@burrowly/shared';

/** Keys the parser reads without quotes: identifiers and dotted paths of them. */
const BARE_KEY = /^[A-Za-z_$][\w$]*(?:\.[\w$]+)*$/;

/** A key as query text: bare when the parser reads it so, otherwise a JSON string. */
export function keyText(key: string): string {
  return BARE_KEY.test(key) ? key : JSON.stringify(key);
}

/**
 * Sort pairs as query text, e.g. `{ age: -1, "first name": 1 }`; empty text
 * for no sort. `parseQuerySort` reads it back to the same pairs.
 */
export function sortText(sort: Sort): string {
  if (sort.length === 0) return '';
  return `{ ${sort.map(([field, direction]) => `${keyText(field)}: ${direction}`).join(', ')} }`;
}
