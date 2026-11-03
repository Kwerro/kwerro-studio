// SPDX-License-Identifier: GPL-3.0-or-later

import { SHELL_PRINT_MAX_BYTES, SHELL_PRINT_MAX_LINES } from '@burrowly/shared/shell';

/*
 * Collects printed lines into batches, so a loop that prints quickly sends
 * a message every so often instead of one per line. A batch keeps at most
 * the protocol's lines and bytes: past either, its oldest lines are dropped
 * and counted, so the output shows where a long run ended.
 *
 * Batches go out when enough time has passed or enough text is waiting,
 * checked as each line arrives (busy code never yields to a timer), and when
 * the evaluation ends.
 */

const FLUSH_INTERVAL_MS = 100;
const FLUSH_BYTES = 1024 * 1024;

export interface PrintBatcherOptions {
  send: (lines: string[], dropped: number) => void;
  now?: () => number;
  maxLines?: number;
  maxBytes?: number;
}

export class PrintBatcher {
  private lines: string[] = [];
  private head = 0;
  private bytes = 0;
  private dropped = 0;
  private lastFlush: number;
  private readonly now: () => number;
  private readonly maxLines: number;
  private readonly maxBytes: number;

  constructor(private readonly options: PrintBatcherOptions) {
    this.now = options.now ?? Date.now;
    this.maxLines = options.maxLines ?? SHELL_PRINT_MAX_LINES;
    this.maxBytes = options.maxBytes ?? SHELL_PRINT_MAX_BYTES;
    this.lastFlush = this.now();
  }

  add(line: string): void {
    this.lines.push(line);
    this.bytes += line.length;
    while (this.lines.length - this.head > this.maxLines || this.bytes > this.maxBytes) {
      this.bytes -= this.lines[this.head]?.length ?? 0;
      this.head += 1;
      this.dropped += 1;
    }
    if (this.now() - this.lastFlush >= FLUSH_INTERVAL_MS || this.bytes >= FLUSH_BYTES) this.flush();
  }

  /** Sends what is waiting, if anything. */
  flush(): void {
    this.lastFlush = this.now();
    if (this.lines.length === this.head && this.dropped === 0) return;
    const lines = this.head === 0 ? this.lines : this.lines.slice(this.head);
    const dropped = this.dropped;
    this.lines = [];
    this.head = 0;
    this.bytes = 0;
    this.dropped = 0;
    this.options.send(lines, dropped);
  }
}
