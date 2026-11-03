// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { SHELL_PRINT_MAX_LINES } from '@burrowly/shared';
import {
  OUTPUT_MAX_BYTES,
  OUTPUT_MAX_ENTRIES,
  appendLines,
  trimEntries,
  type InputEntry,
  type ShellEntry,
} from './output';

const entry = (id: string, code = 'x'): InputEntry => ({
  kind: 'input',
  id,
  code,
  lines: [],
  bytes: 0,
  dropped: 0,
});

describe('appendLines', () => {
  it('adds lines and counts what main dropped', () => {
    const next = appendLines(appendLines(entry('a'), ['1', '22'], 0), ['333'], 4);
    expect(next).toMatchObject({ lines: ['1', '22', '333'], bytes: 6, dropped: 4 });
  });

  it('keeps the newest lines past the line limit', () => {
    const many = Array.from({ length: SHELL_PRINT_MAX_LINES + 5 }, (_, index) => String(index));
    const next = appendLines(entry('a'), many, 0);
    expect(next.lines).toHaveLength(SHELL_PRINT_MAX_LINES);
    expect(next.lines[0]).toBe('5');
    expect(next.dropped).toBe(5);
  });
});

describe('trimEntries', () => {
  it('keeps the newest entries', () => {
    const entries: ShellEntry[] = Array.from({ length: OUTPUT_MAX_ENTRIES + 3 }, (_, index) =>
      entry(String(index)),
    );
    const { entries: kept, removed } = trimEntries(entries);
    expect(removed).toBe(3);
    expect(kept[0]?.id).toBe('3');
  });

  it('drops old entries past the size limit, but never the newest', () => {
    const big = (id: string) => entry(id, 'x'.repeat(OUTPUT_MAX_BYTES / 2 + 1));
    expect(trimEntries([big('a'), big('b'), big('c')]).entries.map((one) => one.id)).toEqual(['c']);
    expect(trimEntries([entry('a')]).removed).toBe(0);
  });
});
