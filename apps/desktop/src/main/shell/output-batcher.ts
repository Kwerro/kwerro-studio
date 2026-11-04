// SPDX-License-Identifier: GPL-3.0-or-later

import { SHELL_OUTPUT_EVENT_MAX_BYTES, SHELL_PRINT_MAX_LINES } from '@burrowly/shared';

/*
 * Collects an evaluation's printed lines in main and sends them to the
 * renderer at most every 250 ms. A batch keeps at most SHELL_PRINT_MAX_LINES
 * lines and SHELL_OUTPUT_EVENT_MAX_BYTES; past either, its oldest lines are
 * dropped and counted, as the host does with its own batches.
 */

const FLUSH_INTERVAL_MS = 250;

export interface OutputBatcherOptions {
  send: (lines: string[], dropped: number) => void;
  maxLines?: number;
  maxBytes?: number;
  intervalMs?: number;
}

export class OutputBatcher {
  private lines: string[] = [];
  private head = 0;
  private bytes = 0;
  private dropped = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly maxLines: number;
  private readonly maxBytes: number;

  constructor(private readonly options: OutputBatcherOptions) {
    this.maxLines = options.maxLines ?? SHELL_PRINT_MAX_LINES;
    this.maxBytes = options.maxBytes ?? SHELL_OUTPUT_EVENT_MAX_BYTES;
  }

  /** Adds a batch from the host, whose own `dropped` lines came before it. */
  add(lines: string[], dropped: number): void {
    this.dropped += dropped;
    for (const line of lines) {
      this.lines.push(line);
      this.bytes += line.length;
    }
    while (this.lines.length - this.head > this.maxLines || this.bytes > this.maxBytes) {
      this.bytes -= this.lines[this.head]?.length ?? 0;
      this.head += 1;
      this.dropped += 1;
    }
    this.timer ??= setTimeout(() => this.flush(), this.options.intervalMs ?? FLUSH_INTERVAL_MS);
  }

  /** Sends what is waiting now; call it before the evaluation's result goes out. */
  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.lines.length === this.head && this.dropped === 0) return;
    const lines = this.lines.slice(this.head);
    const dropped = this.dropped;
    this.lines = [];
    this.head = 0;
    this.bytes = 0;
    this.dropped = 0;
    this.options.send(lines, dropped);
  }
}
