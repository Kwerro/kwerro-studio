// SPDX-License-Identifier: GPL-3.0-or-later

import { mayHoldPassword } from '@burrowly/shared';

/*
 * Up and Down in the shell input walk its history, newest first, the way a
 * terminal does: the first Up keeps what was being typed, and Down past the
 * newest entry brings it back.
 */

export interface HistoryWalk {
  /** The entry shown; -1 for the text being typed. */
  index: number;
  /** The text being typed when the walk began. */
  draft: string;
}

export const freshWalk: HistoryWalk = { index: -1, draft: '' };

/** The next step, or null when there is nowhere to go. */
export function walkHistory(
  history: readonly string[],
  walk: HistoryWalk,
  current: string,
  direction: 'older' | 'newer',
): { walk: HistoryWalk; text: string } | null {
  if (direction === 'older') {
    const index = walk.index + 1;
    const text = history[index];
    if (text === undefined) return null;
    return { walk: { index, draft: walk.index === -1 ? current : walk.draft }, text };
  }
  if (walk.index === -1) return null;
  const index = walk.index - 1;
  return {
    walk: { index, draft: walk.draft },
    text: index === -1 ? walk.draft : (history[index] ?? walk.draft),
  };
}

/** Puts an input first in the history, once; one that may hold a password is left out, as in main. */
export function remember(history: readonly string[], code: string, max: number): string[] {
  if (mayHoldPassword(code)) return [...history];
  return [code, ...history.filter((other) => other !== code)].slice(0, max);
}
