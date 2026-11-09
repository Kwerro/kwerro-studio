// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Fuzzy matching for the command palette: every character typed must appear
 * in the text, in order, ignoring case. Matches score higher at the start of
 * words and in runs, so "nc" finds "New connection" before "Run cursor".
 */

export interface FuzzyMatch {
  score: number;
  /** Positions in the text of the characters matched, for highlighting. */
  positions: number[];
}

const MATCH = 1;
const WORD_START = 8;
const RUN = 5;
const FIRST_CHARACTER = 4;
/** Taken off for each character skipped between two matches, up to `MAX_GAP_PENALTY`. */
const GAP = 0.25;
const MAX_GAP_PENALTY = 3;

/** Whether a match at `index` starts a word: the text's start, after a separator, or camelCase. */
function startsWord(text: string, index: number): boolean {
  if (index === 0) return true;
  const before = text[index - 1]!;
  const here = text[index]!;
  if (/[\s._\-/:()[\]]/.test(before)) return true;
  return before === before.toLowerCase() && here !== here.toLowerCase();
}

/**
 * Scores `query` against `text`, or null when some character of the query is
 * missing. Finds the best placement (dynamic programming over query × text),
 * not merely the first one, so "ab" in "a-b ab" prefers the run.
 */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return { score: 0, positions: [] };
  const haystack = text.toLowerCase();
  const n = needle.length;
  const m = haystack.length;
  if (n > m) return null;

  // best[i][j]: the best score with needle[0..i] matched and needle[i] at text j.
  const best: Float64Array[] = Array.from({ length: n }, () => new Float64Array(m).fill(-Infinity));
  const from: Int32Array[] = Array.from({ length: n }, () => new Int32Array(m).fill(-1));

  for (let i = 0; i < n; i += 1) {
    let bestBefore = -Infinity;
    let bestBeforeAt = -1;
    for (let j = i; j < m; j += 1) {
      // The best placement of needle[i - 1] at or before j - 2 (a gap of at least one).
      if (i > 0 && j >= 2) {
        const candidate = best[i - 1]![j - 2]!;
        if (candidate > bestBefore) {
          bestBefore = candidate;
          bestBeforeAt = j - 2;
        }
      }
      if (haystack[j] !== needle[i]) continue;
      const bonus =
        MATCH + (startsWord(text, j) ? WORD_START : 0) + (j === 0 ? FIRST_CHARACTER : 0);
      if (i === 0) {
        best[0]![j] = bonus - Math.min(j * GAP, MAX_GAP_PENALTY);
        continue;
      }
      const run = j >= 1 ? best[i - 1]![j - 1]! + RUN : -Infinity;
      const gapped =
        bestBeforeAt >= 0
          ? bestBefore - Math.min((j - bestBeforeAt - 1) * GAP, MAX_GAP_PENALTY)
          : -Infinity;
      if (run === -Infinity && gapped === -Infinity) continue;
      if (run >= gapped) {
        best[i]![j] = run + bonus;
        from[i]![j] = j - 1;
      } else {
        best[i]![j] = gapped + bonus;
        from[i]![j] = bestBeforeAt;
      }
    }
  }

  let end = -1;
  let score = -Infinity;
  for (let j = 0; j < m; j += 1) {
    if (best[n - 1]![j]! > score) {
      score = best[n - 1]![j]!;
      end = j;
    }
  }
  if (end < 0) return null;
  const positions: number[] = [];
  for (let i = n - 1, j = end; i >= 0; j = from[i]![j]!, i -= 1) positions.unshift(j);
  return { score, positions };
}

/**
 * The items matching `query`, best first; ties keep their order. With an empty
 * query every item is kept, in order.
 */
export function rankByFuzzyMatch<T>(
  query: string,
  items: readonly T[],
  textOf: (item: T) => string,
): Array<{ item: T; match: FuzzyMatch }> {
  return items
    .map((item, index) => ({ item, index, match: fuzzyMatch(query, textOf(item)) }))
    .filter((entry): entry is { item: T; index: number; match: FuzzyMatch } => entry.match !== null)
    .sort((a, b) => b.match.score - a.match.score || a.index - b.index)
    .map(({ item, match }) => ({ item, match }));
}
