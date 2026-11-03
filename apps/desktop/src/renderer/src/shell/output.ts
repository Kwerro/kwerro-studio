// SPDX-License-Identifier: GPL-3.0-or-later

import {
  SHELL_PRINT_MAX_BYTES,
  SHELL_PRINT_MAX_LINES,
  type ShellEvaluateResponse,
} from '@burrowly/shared';

/*
 * What a shell tab shows: one entry per input (the input, what it printed,
 * how it ended) and a line where the shell restarted. Each entry keeps the
 * newest SHELL_PRINT_MAX_LINES printed lines and SHELL_PRINT_MAX_BYTES of
 * them, counting what it drops; the tab keeps the newest OUTPUT_MAX_ENTRIES
 * entries and OUTPUT_MAX_BYTES of them.
 */

export const OUTPUT_MAX_ENTRIES = 200;
export const OUTPUT_MAX_BYTES = 64 * 1024 * 1024;

export type EntryResult =
  | { kind: 'response'; response: ShellEvaluateResponse }
  /** The input did not reach the shell, or main refused it. */
  | { kind: 'failed'; message: string };

export type ShellEntry =
  | {
      kind: 'input';
      /** The evaluation's id. */
      id: string;
      code: string;
      lines: string[];
      /** Characters in `lines`. */
      bytes: number;
      /** Printed lines left out, here or by main, to stay within the limits. */
      dropped: number;
      /** Undefined while the input runs. */
      result?: EntryResult;
      /** The user cancelled a destructive write, which stopped the input. */
      cancelled?: boolean;
    }
  | { kind: 'restarted'; id: string };

export type InputEntry = Extract<ShellEntry, { kind: 'input' }>;

/** Adds a batch of printed lines to an entry, keeping within its limits. */
export function appendLines(entry: InputEntry, lines: string[], dropped: number): InputEntry {
  const kept = [...entry.lines, ...lines];
  let bytes = entry.bytes + lines.reduce((total, line) => total + line.length, 0);
  let head = 0;
  while (kept.length - head > SHELL_PRINT_MAX_LINES || bytes > SHELL_PRINT_MAX_BYTES) {
    bytes -= kept[head]?.length ?? 0;
    head += 1;
  }
  return {
    ...entry,
    lines: head === 0 ? kept : kept.slice(head),
    bytes,
    dropped: entry.dropped + dropped + head,
  };
}

function sizeOf(entry: ShellEntry | undefined): number {
  if (entry?.kind !== 'input') return 0;
  const outcome = entry.result?.kind === 'response' ? entry.result.response.outcome : undefined;
  const display =
    outcome?.kind === 'value'
      ? outcome.display.type === 'data'
        ? outcome.display.ejson.length
        : outcome.display.text.length
      : 0;
  return entry.code.length + entry.bytes + display;
}

/** Drops the oldest entries past the limits; returns how many went. */
export function trimEntries(entries: ShellEntry[]): { entries: ShellEntry[]; removed: number } {
  let total = entries.reduce((sum, entry) => sum + sizeOf(entry), 0);
  let start = Math.max(0, entries.length - OUTPUT_MAX_ENTRIES);
  for (let index = 0; index < start; index += 1) total -= sizeOf(entries[index]);
  // Never drops the newest entry, however large.
  while (total > OUTPUT_MAX_BYTES && start < entries.length - 1) {
    total -= sizeOf(entries[start]);
    start += 1;
  }
  return start === 0 ? { entries, removed: 0 } : { entries: entries.slice(start), removed: start };
}
