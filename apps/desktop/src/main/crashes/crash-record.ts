// SPDX-License-Identifier: GPL-3.0-or-later

import type { CrashEntry, CrashProcess } from '@burrowly/shared';

/** Which of Burrowly's processes a child that ended was, from Electron's details. */
export function crashProcessOf(details: { type: string; name?: string | undefined }): CrashProcess {
  if (details.type === 'GPU') return 'gpu';
  if (details.type !== 'Utility') return 'other';
  // The service names fork-shell-host.ts and fork-data-host.ts give their hosts.
  if (details.name === 'Burrowly Shell') return 'shell-host';
  if (details.name === 'Burrowly Data') return 'data-host';
  return 'utility';
}

/**
 * The reasons that are crashes. `clean-exit` is not one, nor is `killed`:
 * Burrowly ends its own hosts on Stop, Restart or a stall, and the user or the
 * system may end a process on purpose.
 */
const CRASH_REASONS = new Set([
  'crashed',
  'oom',
  'abnormal-exit',
  'launch-failed',
  'integrity-failure',
  'memory-eviction',
]);

export function isCrash(reason: string): boolean {
  return CRASH_REASONS.has(reason);
}

/** Electron's reason as kept: its own words, or `other` for anything unexpected. */
export function crashReason(reason: string): string {
  return /^[a-z-]{1,40}$/.test(reason) ? reason : 'other';
}

/** A frame of a stack, without a path: `fn (index.js:12:3)`. Other lines are dropped. */
const FRAME = /^\s*at (?:(.+?) )?\(?(?:.*[\\/])?([\w.-]+\.(?:js|mjs|cjs|ts)):(\d+):(\d+)\)?$/;

/**
 * What is kept of an error in main: its name, its code when it is one of
 * Node's or ours (upper-case words), and its stack frames without paths. The
 * message is never kept, as it can quote a server's words or a document.
 */
export function crashError(error: unknown): NonNullable<CrashEntry['error']> {
  const name = error instanceof Error && /^[A-Za-z]{1,60}$/.test(error.name) ? error.name : 'Error';
  const code = (error as { code?: unknown } | null)?.code;
  const stack = error instanceof Error ? (error.stack ?? '') : '';
  const frames = stack
    .split('\n')
    .map((line) => FRAME.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .slice(0, 20)
    .map(([, fn, file, line, column]) => {
      const where = `${file}:${line}:${column}`;
      return fn && /^[\w$.<>[\] ]{1,100}$/.test(fn) ? `${fn} (${where})` : where;
    });
  return {
    name,
    ...(typeof code === 'string' && /^[A-Z0-9_]{1,60}$/.test(code) && { code }),
    frames,
  };
}
