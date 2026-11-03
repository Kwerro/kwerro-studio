// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { parseCanonical } from '@burrowly/core';
import {
  ShellHostMessageSchema,
  type ShellDisplay,
  type ShellEndReason,
  type ShellHostRequest,
  type ShellNotice,
  type ShellOutcome,
} from '@burrowly/shared';
import type { Logger } from '../logger';

/*
 * One shell host, seen from main. The host is an Electron utility process
 * that runs user JavaScript, so main treats it as untrusted: every message is
 * checked against the protocol schemas, and one that does not fit, or does
 * not belong to the running evaluation, ends the host. So does a result whose
 * Extended JSON does not read as the data it claims to be.
 *
 * One evaluation runs at a time. Stop asks the host to interrupt it; if no
 * result arrives within the grace period, the host is killed. A watchdog
 * does the same if the host's own time limit somehow fails. Nothing the host
 * sends (input, output, errors) is ever logged.
 */

const DEFAULT_READY_TIMEOUT_MS = 15_000;
const DEFAULT_STOP_GRACE_MS = 2_000;
/** How long past its time limit an evaluation may run before the host is killed. */
const DEFAULT_WATCHDOG_GRACE_MS = 5_000;

/** The utility process, behind the few operations main uses. */
export interface ShellChild {
  postMessage(message: ShellHostRequest): void;
  onMessage(listener: (message: unknown) => void): void;
  onExit(listener: (code: number) => void): void;
  kill(): void;
}

export type ShellRunOutcome = ShellOutcome | { kind: 'hostEnded'; reason: ShellEndReason };

export interface ShellRun {
  outcome: ShellRunOutcome;
  notice?: ShellNotice;
}

export interface EvaluateOptions {
  /** Ties printed output to this evaluation; a new id when not given. */
  evaluationId?: string;
  timeLimitMs: number;
  /** A batch of printed lines; `dropped` counts lines the host left out of it. */
  onPrint: (lines: string[], dropped: number) => void;
}

export interface ShellProcessOptions {
  fork: () => ShellChild;
  logger: Logger;
  /** Called once when the host ends, for whatever reason, whether or not an evaluation ran. */
  onEnded?: (reason: ShellEndReason) => void;
  readyTimeoutMs?: number;
  stopGraceMs?: number;
  watchdogGraceMs?: number;
}

interface Running {
  evaluationId: string;
  onPrint: (lines: string[], dropped: number) => void;
  resolve(run: ShellRun): void;
  timers: Array<ReturnType<typeof setTimeout>>;
}

export class ShellProcessError extends Error {
  constructor(readonly code: 'START_FAILED' | 'BUSY' | 'ENDED') {
    super(`Shell host: ${code}`);
    this.name = 'ShellProcessError';
  }
}

export class ShellProcess {
  private running: Running | undefined;
  private ended: ShellEndReason | undefined;
  private endReason: ShellEndReason = 'crashed';

  private constructor(
    private readonly child: ShellChild,
    private readonly options: ShellProcessOptions,
  ) {}

  /** Starts a host and waits until its engine is ready. */
  static start(options: ShellProcessOptions): Promise<ShellProcess> {
    const child = options.fork();
    const shell = new ShellProcess(child, options);
    return new Promise((resolve, reject) => {
      let ready = false;
      const timer = setTimeout(() => {
        options.logger.warn('shell.start_timeout');
        shell.end('crashed');
        reject(new ShellProcessError('START_FAILED'));
      }, options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS);

      child.onMessage((raw) => {
        if (ready) return shell.receive(raw);
        const parsed = ShellHostMessageSchema.safeParse(raw);
        if (parsed.success && parsed.data.type === 'ready') {
          ready = true;
          clearTimeout(timer);
          options.logger.info('shell.host_started');
          resolve(shell);
          return;
        }
        clearTimeout(timer);
        shell.end('protocolError');
        reject(new ShellProcessError('START_FAILED'));
      });
      child.onExit((code) => {
        shell.exited(code);
        if (!ready) {
          clearTimeout(timer);
          reject(new ShellProcessError('START_FAILED'));
        }
      });
    });
  }

  get isRunning(): boolean {
    return this.running !== undefined;
  }

  get hasEnded(): boolean {
    return this.ended !== undefined;
  }

  evaluate(
    code: string,
    { evaluationId = randomUUID(), timeLimitMs, onPrint }: EvaluateOptions,
  ): Promise<ShellRun> {
    if (this.ended) return Promise.reject(new ShellProcessError('ENDED'));
    if (this.running) return Promise.reject(new ShellProcessError('BUSY'));
    return new Promise((resolve) => {
      const watchdog = setTimeout(
        () => {
          this.options.logger.warn('shell.watchdog_killed');
          this.end('killedAfterStop');
        },
        timeLimitMs + (this.options.watchdogGraceMs ?? DEFAULT_WATCHDOG_GRACE_MS),
      );
      this.running = { evaluationId, onPrint, resolve, timers: [watchdog] };
      this.child.postMessage({ type: 'evaluate', evaluationId, code, timeLimitMs });
    });
  }

  /** Stops the running evaluation; kills the host if it does not stop in time. */
  stop(): void {
    const running = this.running;
    if (!running || this.ended) return;
    this.child.postMessage({ type: 'stop', evaluationId: running.evaluationId });
    running.timers.push(
      setTimeout(() => {
        if (this.running !== running) return;
        this.options.logger.warn('shell.killed_after_stop');
        this.end('killedAfterStop');
      }, this.options.stopGraceMs ?? DEFAULT_STOP_GRACE_MS),
    );
  }

  /** Ends the host; a running evaluation ends with `closed`. */
  close(): void {
    this.end('closed');
  }

  private receive(raw: unknown): void {
    const parsed = ShellHostMessageSchema.safeParse(raw);
    const running = this.running;
    const message = parsed.success ? parsed.data : undefined;
    if (!message || message.type === 'ready' || message.evaluationId !== running?.evaluationId) {
      this.options.logger.warn('shell.protocol_error');
      this.end('protocolError');
      return;
    }
    if (message.type === 'print') {
      running.onPrint(message.lines, message.dropped);
      return;
    }
    if (message.outcome.kind === 'value' && !isWellFormed(message.outcome.display)) {
      this.options.logger.warn('shell.protocol_error');
      this.end('protocolError');
      return;
    }
    this.finish(
      message.notice
        ? { outcome: message.outcome, notice: message.notice }
        : { outcome: message.outcome },
    );
  }

  private finish(run: ShellRun): void {
    const running = this.running;
    if (!running) return;
    this.running = undefined;
    running.timers.forEach(clearTimeout);
    running.resolve(run);
  }

  private end(reason: ShellEndReason): void {
    if (this.ended) return;
    this.endReason = reason;
    this.child.kill();
    this.exited(undefined);
  }

  private exited(code: number | undefined): void {
    if (this.ended) return;
    this.ended = this.endReason;
    if (code !== undefined) this.options.logger.warn('shell.host_exited', { code });
    this.finish({ outcome: { kind: 'hostEnded', reason: this.ended } });
    this.options.onEnded?.(this.ended);
  }
}

/** Data reads as Extended JSON of the shape it claims: one document, or an array of them. */
function isWellFormed(display: ShellDisplay): boolean {
  if (display.type === 'text') return true;
  let value;
  try {
    value = parseCanonical(display.ejson);
  } catch {
    return false;
  }
  switch (display.shape) {
    case 'document':
      return value.type === 'document';
    case 'documents':
      return value.type === 'array' && value.items.every((item) => item.type === 'document');
    case 'value':
      return true;
  }
}
