// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { parseCanonical } from '@burrowly/core';
import {
  SHELL_CALLS_MAX_PENDING,
  ShellHostMessageSchema,
  ShellOperationSchema,
  type ShellCallReply,
  type ShellDisplay,
  type ShellEndReason,
  type ShellError,
  type ShellHostRequest,
  type ShellNotice,
  type ShellOperation,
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
 * The host's database calls are checked against the operation list; one that
 * does not fit is answered with an error (it holds what the user typed), and
 * the rest go to `onCall`. Replies go only to the evaluation still running.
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
/** How long the editor waits for the host's names and syntax check. */
const DEFAULT_INSPECT_TIMEOUT_MS = 2_000;
/** Inspections waiting for the host at once; past it, the editor gets no names. */
const MAX_PENDING_INSPECTIONS = 4;

/** The host's answer to `inspect`: global names, and why the code does not compile. */
export interface ShellInspection {
  names: string[];
  syntaxError?: ShellError;
}

const NOTHING: ShellInspection = { names: [] };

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
  /** The shell's database, which `db` starts at. */
  database: string;
  /** A batch of printed lines; `dropped` counts lines the host left out of it. */
  onPrint: (lines: string[], dropped: number) => void;
  /** Runs a database call; without it, every call is refused. */
  onCall?: (operation: ShellOperation) => Promise<ShellCallReply>;
}

export interface ShellProcessOptions {
  fork: () => ShellChild;
  logger: Logger;
  /** Called once when the host ends, for whatever reason, whether or not an evaluation ran. */
  onEnded?: (reason: ShellEndReason) => void;
  readyTimeoutMs?: number;
  stopGraceMs?: number;
  watchdogGraceMs?: number;
  inspectTimeoutMs?: number;
}

interface Running {
  evaluationId: string;
  onPrint: (lines: string[], dropped: number) => void;
  onCall: ((operation: ShellOperation) => Promise<ShellCallReply>) | undefined;
  /** Calls waiting for an answer, by id. */
  calls: Set<number>;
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
  private readonly inspections = new Map<number, (answer: ShellInspection) => void>();
  /** Inspections that timed out: an answer that comes after all is ignored, not a protocol error. */
  private readonly expired = new Set<number>();
  private nextInspection = 0;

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
    { evaluationId = randomUUID(), timeLimitMs, database, onPrint, onCall }: EvaluateOptions,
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
      this.running = {
        evaluationId,
        onPrint,
        onCall,
        calls: new Set(),
        resolve,
        timers: [watchdog],
      };
      this.child.postMessage({ type: 'evaluate', evaluationId, code, timeLimitMs, database });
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

  /**
   * The shell's global names and, with `code`, whether it compiles: nothing
   * runs. Between evaluations only; otherwise, or if the host is slow, no
   * names and no error.
   */
  inspect(code?: string): Promise<ShellInspection> {
    if (this.ended || this.running || this.inspections.size >= MAX_PENDING_INSPECTIONS) {
      return Promise.resolve(NOTHING);
    }
    const requestId = this.nextInspection++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.inspections.delete(requestId);
        this.expired.add(requestId);
        resolve(NOTHING);
      }, this.options.inspectTimeoutMs ?? DEFAULT_INSPECT_TIMEOUT_MS);
      this.inspections.set(requestId, (answer) => {
        clearTimeout(timer);
        this.inspections.delete(requestId);
        resolve(answer);
      });
      this.child.postMessage({
        type: 'inspect',
        requestId,
        ...(code !== undefined && { code }),
      });
    });
  }

  /** Ends the host; a running evaluation ends with `closed`. */
  close(): void {
    this.end('closed');
  }

  private receive(raw: unknown): void {
    const parsed = ShellHostMessageSchema.safeParse(raw);
    const running = this.running;
    const message = parsed.success ? parsed.data : undefined;
    if (message?.type === 'inspected') {
      const answer = this.inspections.get(message.requestId);
      if (answer) {
        answer(
          message.syntaxError
            ? { names: message.names, syntaxError: message.syntaxError }
            : { names: message.names },
        );
      } else if (!this.expired.delete(message.requestId)) {
        this.options.logger.warn('shell.protocol_error');
        this.end('protocolError');
      }
      return;
    }
    if (!message || message.type === 'ready' || message.evaluationId !== running?.evaluationId) {
      this.options.logger.warn('shell.protocol_error');
      this.end('protocolError');
      return;
    }
    if (message.type === 'print') {
      running.onPrint(message.lines, message.dropped);
      return;
    }
    if (message.type === 'call') {
      if (running.calls.has(message.callId)) {
        this.options.logger.warn('shell.protocol_error');
        this.end('protocolError');
        return;
      }
      this.call(running, message.callId, message.operation);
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

  /** Runs a call, and answers it if its evaluation is still running. */
  private call(running: Running, callId: number, raw: unknown): void {
    const operation = ShellOperationSchema.safeParse(raw);
    const answer = (reply: ShellCallReply): void => {
      running.calls.delete(callId);
      if (this.running !== running || this.ended) return;
      this.child.postMessage({ type: 'reply', evaluationId: running.evaluationId, callId, reply });
    };
    running.calls.add(callId);
    if (!operation.success) {
      answer(refusal('The shell asked for something Burrowly does not do.'));
      return;
    }
    if (running.calls.size > SHELL_CALLS_MAX_PENDING) {
      answer(refusal('Too many database calls are waiting at once.'));
      return;
    }
    if (!running.onCall) {
      answer(refusal('This shell cannot reach a database.'));
      return;
    }
    running
      .onCall(operation.data)
      .then(answer, () => answer(refusal('The call could not be completed.')));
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
    for (const answer of [...this.inspections.values()]) answer(NOTHING);
    this.options.onEnded?.(this.ended);
  }
}

function refusal(message: string): ShellCallReply {
  return { ok: false, error: { name: 'BurrowlyError', message } };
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
  if (display.explain !== undefined && display.shape !== 'document') return false;
  switch (display.shape) {
    case 'document':
      return value.type === 'document';
    case 'documents':
      return value.type === 'array' && value.items.every((item) => item.type === 'document');
    case 'value':
      return true;
  }
}
