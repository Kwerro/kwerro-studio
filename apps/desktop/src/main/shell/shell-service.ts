// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import type { MongoClient } from 'mongodb';
import {
  SHELL_COMPLETE_MAX_COLLECTIONS,
  SHELL_MAX_OPEN,
  SHELL_TIME_LIMIT_MS,
  type ShellEvaluateRequest,
  type ShellCallReply,
  type ShellCompleteRequest,
  type ShellCompleteResponse,
  type ShellGlobalsRequest,
  type ShellGlobalsResponse,
  type ShellEvaluateResponse,
  type ShellConfirmAnswer,
  type ShellConfirmRequest,
  type ShellOperation,
  type ShellOutput,
  type ShellRef,
  type ShellStatus,
  type ShellStatusEvent,
} from '@burrowly/shared';
import { numericCode } from '../browse/browse-errors';
import type { WriteService } from '../edit/write-service';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import { OutputBatcher } from './output-batcher';
import type { PasswordGate } from './password-gate';
import type { ShellHistory } from './shell-history';
import { TypedPasswordError, shellComment } from './shell-commands';
import { ShellCursors, runShellRead, shellCallError } from './shell-reads';
import { ShellSessions } from './shell-sessions';
import { ShellStreams, type ShellWatchService } from './shell-watch';
import type { ConfirmAnswer, ShellWriteContext } from './shell-writes';
import { type ShellProcess, ShellProcessError, type ShellProcessOptions } from './shell-process';

/*
 * The shells open in the window: one shell host process each (D9). A shell
 * belongs to a connection and a database. Its process is ended when the
 * shell is closed or restarted, when its connection closes, and when the
 * window reloads or closes; a crash leaves the shell `crashed` until Restart.
 *
 * Database calls run on the connection's client in main (D2), through the
 * reads in shell-reads.ts. Its cursors close when it ends, apart from the one
 * `it` goes on with. Stop aborts the running input's calls at once, and kills
 * its operations on the server, found by the comment every one of them
 * carries; so does any other early end (the time limit, memory, a host that
 * ended or crashed), and then all its cursors close.
 *
 * Inputs are kept in history as they start (when the connection remembers
 * history). Nothing the user types or the shell prints is logged: only
 * operation names, error codes and counts.
 */

export interface ShellServiceOptions {
  /** The live client of a connected connection. */
  client: (connectionId: string) => MongoClient | undefined;
  /** Whether a connection is read-only; true for one that no longer exists. */
  readOnly: (connectionId: string) => Promise<boolean>;
  /** Starts a host; `ShellProcess.start` with the utility process in the app. */
  startProcess: (options: Pick<ShellProcessOptions, 'onEnded'>) => Promise<ShellProcess>;
  history: Pick<ShellHistory, 'record' | 'forget'>;
  /** Runs the shell's writes, as it runs Script mode's, and kills a stopped input's operations. */
  writes: ShellWriteContext['writes'] & Pick<WriteService, 'killOperations'>;
  /** Opens and reads the shell's change streams. */
  watches: ShellWatchService;
  sendOutput: (output: ShellOutput) => void;
  sendStatus: (status: ShellStatusEvent) => void;
  /** Asks the renderer to confirm a destructive write; answered through `answerConfirm`. */
  sendConfirm: (request: ShellConfirmRequest) => void;
  /** Asks for a password in main's window; undefined for none, also when `signal` ends the wait. */
  askPassword: (connectionId: string, signal: AbortSignal) => Promise<string | undefined>;
  /** The app's one gate, `ReadOperations.passwordGate`: any shell or tab could list operations. */
  passwordGate: PasswordGate;
  logger: Logger;
  timeLimitMs?: number;
  newId?: () => string;
}

interface Shell extends ShellRef {
  id: string;
  /** Undefined while (re)starting, or after its connection closed. */
  process: ShellProcess | undefined;
  status: ShellStatus;
  /** Counts starts, so a process that ends after Restart does not mark the new one. */
  generation: number;
  cursors: ShellCursors;
  streams: ShellStreams;
  /** Unlike cursors and streams, sessions outlive the input that started them. */
  sessions: ShellSessions;
  /** Passwords from `passwordPrompt()`, by the id the shell holds; gone when its input ends. */
  passwords: Map<string, string>;
  /** The running input, where it is kept in history, and what aborts its database calls. */
  running:
    { evaluationId: string; code: string; ref: ShellRef; calls: AbortController } | undefined;
}

/**
 * How long after the time limit main ends what an input waits for. The host's
 * clock starts a moment after main's, and a call ended before the host's
 * deadline reads as an ordinary failure rather than the time limit.
 */
const TIME_LIMIT_MARGIN_MS = 250;

const notFound = () => new UserFacingError('NOT_FOUND', 'This shell is closed.');

export class ShellService {
  private readonly shells = new Map<string, Shell>();
  /** Destructive writes waiting for the user, by confirmation id. */
  private readonly confirmations = new Map<
    string,
    { shellId: string; answer: (answer: ConfirmAnswer) => void }
  >();
  constructor(private readonly options: ShellServiceOptions) {}

  async open(ref: ShellRef): Promise<{ shellId: string }> {
    this.requireConnected(ref.connectionId);
    if (this.shells.size >= SHELL_MAX_OPEN) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        `At most ${SHELL_MAX_OPEN} shells can be open at once. Close one first.`,
      );
    }
    const shell: Shell = {
      id: (this.options.newId ?? randomUUID)(),
      connectionId: ref.connectionId,
      database: ref.database,
      process: undefined,
      status: 'idle',
      generation: 0,
      cursors: new ShellCursors(),
      streams: new ShellStreams(this.options.watches, ref.connectionId),
      sessions: new ShellSessions(),
      passwords: new Map(),
      running: undefined,
    };
    this.shells.set(shell.id, shell);
    try {
      await this.start(shell);
    } catch (error: unknown) {
      this.shells.delete(shell.id);
      throw error;
    }
    this.options.logger.info('shell.opened', { open: this.shells.size });
    return { shellId: shell.id };
  }

  async evaluate({
    shellId,
    evaluationId,
    code,
  }: ShellEvaluateRequest): Promise<ShellEvaluateResponse> {
    const shell = this.shells.get(shellId);
    if (!shell) throw notFound();
    const host = shell.process;
    if (!host || host.hasEnded) {
      throw new UserFacingError('UNAVAILABLE', 'This shell has ended. Restart it to go on.');
    }
    if (host.isRunning) {
      throw new UserFacingError('INVALID_REQUEST', 'The shell is still running an input.');
    }
    // An input is kept as it starts; a history that cannot be written must not stop it.
    const ref = { connectionId: shell.connectionId, database: shell.database };
    void this.options.history.record(ref, code).catch((error: unknown) => {
      this.options.logger.warn('shell.history_not_recorded', {
        code: (error as NodeJS.ErrnoException).code ?? 'unknown',
      });
    });
    const output = new OutputBatcher({
      send: (lines, dropped) => this.options.sendOutput({ shellId, evaluationId, lines, dropped }),
    });
    this.setStatus(shell, 'running');
    const calls = new AbortController();
    const running = { evaluationId, code, ref, calls };
    shell.running = running;
    const timeLimitMs = this.options.timeLimitMs ?? SHELL_TIME_LIMIT_MS;
    // The host stops busy code at the limit; this ends what it waits for in main
    // (a slow call, an unanswered confirmation), so it reaches that check.
    const limit = setTimeout(() => {
      calls.abort();
      this.endServerOperations(shell, evaluationId);
    }, timeLimitMs + TIME_LIMIT_MARGIN_MS);
    const run = await host.evaluate(code, {
      evaluationId,
      timeLimitMs,
      database: shell.database,
      onPrint: (lines, dropped) => output.add(lines, dropped),
      onCall: (operation) => this.call(shell, evaluationId, calls.signal, operation),
    });
    clearTimeout(limit);
    calls.abort();
    shell.passwords.clear();
    if (shell.running === running) shell.running = undefined;
    shell.streams.endEvaluation(evaluationId);
    if (run.outcome.kind === 'stopped' || run.outcome.kind === 'hostEnded') {
      shell.cursors.closeEvaluation(evaluationId);
      this.endServerOperations(shell, evaluationId);
    } else {
      shell.cursors.endEvaluation(evaluationId);
    }
    output.flush();
    // A shell closed while it ran has already said so.
    if (shell.process === host && !host.hasEnded) this.setStatus(shell, 'idle');
    return run;
  }

  /** Runs one database call of a running input. */
  private async call(
    shell: Shell,
    evaluationId: string,
    signal: AbortSignal,
    operation: ShellOperation,
  ): Promise<ShellCallReply> {
    if (signal.aborted) return { ok: false, error: shellCallError(undefined, signal) };
    if (operation.op === 'use') {
      shell.database = operation.database;
      this.sendStatus(shell);
      return { ok: true, ejson: 'null' };
    }
    const client = this.options.client(shell.connectionId);
    if (!client) {
      return { ok: false, error: { name: 'BurrowlyError', message: 'The connection is closed.' } };
    }
    try {
      // Read for each call, so a profile made read-only applies at once.
      const readOnly = await this.options.readOnly(shell.connectionId).catch(() => true);
      if (operation.op === 'passwordPrompt') return await this.askPassword(shell, readOnly, signal);
      return await runShellRead(operation, {
        client,
        readOnly,
        evaluationId,
        signal,
        cursors: shell.cursors,
        streams: shell.streams,
        sessions: shell.sessions,
        passwordGate: this.options.passwordGate,
        writes: {
          connectionId: shell.connectionId,
          writes: this.options.writes,
          confirm: (write) => this.confirm(shell, evaluationId, write, signal),
          stopInput: () => this.stop(shell.id),
          takePassword: (id) => {
            const password = shell.passwords.get(id);
            shell.passwords.delete(id);
            return password;
          },
          passwordGate: this.options.passwordGate,
          signal,
        },
      });
    } catch (error: unknown) {
      if (error instanceof TypedPasswordError) this.forgetInput(shell);
      const failure = shellCallError(error, signal);
      this.options.logger.info('shell.call_failed', {
        operation: operation.op,
        code: failure.code ?? failure.name,
      });
      return { ok: false, error: failure };
    }
  }

  /** Takes the running input out of history: it held a password its text did not show. */
  private forgetInput({ running }: Shell): void {
    if (!running) return;
    this.options.history.forget(running.ref, running.code).catch((error: unknown) => {
      this.options.logger.warn('shell.history_not_forgotten', {
        code: (error as NodeJS.ErrnoException).code ?? 'unknown',
      });
    });
  }

  /** `passwordPrompt()`: keeps the password here, and gives the shell an id standing for it. */
  private async askPassword(
    shell: Shell,
    readOnly: boolean,
    signal: AbortSignal,
  ): Promise<ShellCallReply> {
    if (readOnly) {
      throw new UserFacingError(
        'READ_ONLY',
        'This connection is read-only, so nothing here takes a password.',
      );
    }
    const password = await this.options.askPassword(shell.connectionId, signal);
    this.options.logger.info('shell.password_prompt', { answered: password !== undefined });
    signal.throwIfAborted();
    if (password === undefined) {
      this.stop(shell.id);
      throw new UserFacingError('CANCELLED', 'The password prompt was cancelled.');
    }
    // An id no one can guess, whatever `newId` the service was given.
    const id = randomUUID();
    shell.passwords.set(id, password);
    return { ok: true, ejson: JSON.stringify(id) };
  }

  /** Asks the user about a destructive write; unconfirmed if the input ends first. */
  private confirm(
    shell: Shell,
    evaluationId: string,
    write: ShellConfirmRequest['write'],
    signal: AbortSignal,
  ): Promise<ConfirmAnswer> {
    const confirmId = randomUUID();
    return new Promise((resolve) => {
      const done = (answer: ConfirmAnswer): void => {
        this.confirmations.delete(confirmId);
        signal.removeEventListener('abort', ended);
        resolve(answer);
      };
      const ended = (): void => done({ confirmed: false });
      if (signal.aborted) return ended();
      signal.addEventListener('abort', ended, { once: true });
      this.confirmations.set(confirmId, { shellId: shell.id, answer: done });
      this.options.sendConfirm({ shellId: shell.id, evaluationId, confirmId, write });
    });
  }

  /** The user's answer to a destructive write; false when it no longer waits. */
  answerConfirm({ shellId, confirmId, confirmed, confirmation }: ShellConfirmAnswer): {
    accepted: boolean;
  } {
    const waiting = this.confirmations.get(confirmId);
    if (!waiting || waiting.shellId !== shellId) return { accepted: false };
    waiting.answer(
      confirmed
        ? { confirmed: true, ...(confirmation !== undefined && { confirmation }) }
        : { confirmed: false },
    );
    this.options.logger.info('shell.write_confirmed', { confirmed });
    return { accepted: true };
  }

  stop(shellId: string): { stopped: boolean } {
    const shell = this.shells.get(shellId);
    const host = shell?.process;
    if (!shell || !host?.isRunning) return { stopped: false };
    // The input's waiting calls fail at once, so its JavaScript reaches the stop check.
    shell.running?.calls.abort();
    host.stop();
    // Killed now rather than when the input ends, which may take the grace period.
    if (shell.running) this.endServerOperations(shell, shell.running.evaluationId);
    return { stopped: true };
  }

  /**
   * Kills what an input still runs on the server. The connection's own user may
   * kill its own operations; a failure leaves them to their 30 s limit.
   */
  private endServerOperations(shell: Shell, evaluationId: string): void {
    if (!this.options.client(shell.connectionId)) return;
    this.options.writes
      .killOperations(shell.connectionId, shellComment(evaluationId))
      .catch((error: unknown) => {
        this.options.logger.warn('shell.kill_failed', { code: numericCode(error) ?? 'unknown' });
      });
  }

  /**
   * For completion: a database's collection names, on the shell's connection.
   * Nothing to offer is an empty list, never an error the editor would show.
   */
  async complete({ shellId, database }: ShellCompleteRequest): Promise<ShellCompleteResponse> {
    const shell = this.shells.get(shellId);
    if (!shell) throw notFound();
    const client = this.options.client(shell.connectionId);
    if (!client) return { collections: [] };
    try {
      const infos = await client
        .db(database)
        .listCollections({}, { nameOnly: true, authorizedCollections: true, maxTimeMS: 5_000 })
        .toArray();
      const collections = infos
        .map(({ name }) => name)
        .filter((name) => typeof name === 'string' && name.length <= 255)
        .sort()
        .slice(0, SHELL_COMPLETE_MAX_COLLECTIONS);
      return { collections };
    } catch (error: unknown) {
      this.options.logger.info('shell.complete_failed', { code: numericCode(error) ?? 'unknown' });
      return { collections: [] };
    }
  }

  /** For the editor: the shell's global names, and whether `code` compiles. Nothing runs. */
  async globals({ shellId, code }: ShellGlobalsRequest): Promise<ShellGlobalsResponse> {
    const shell = this.shells.get(shellId);
    if (!shell) throw notFound();
    const host = shell.process;
    if (!host || host.hasEnded) return { names: [] };
    return host.inspect(code);
  }

  /** Ends the shell's process and starts a new one; its variables are lost. */
  async restart(shellId: string): Promise<{ shellId: string }> {
    const shell = this.shells.get(shellId);
    if (!shell) throw notFound();
    this.requireConnected(shell.connectionId);
    const old = shell.process;
    shell.process = undefined;
    old?.close();
    shell.cursors.closeAll();
    shell.streams.closeAll();
    shell.sessions.closeAll();
    await this.start(shell);
    this.options.logger.info('shell.restarted');
    return { shellId };
  }

  close(shellId: string): { closed: boolean } {
    const shell = this.shells.get(shellId);
    if (!shell) return { closed: false };
    this.shells.delete(shellId);
    shell.process?.close();
    shell.cursors.closeAll();
    shell.streams.closeAll();
    shell.sessions.closeAll();
    this.options.logger.info('shell.closed', { open: this.shells.size });
    return { closed: true };
  }

  /** Ends the processes of a connection's shells; the shells stay, `closed`, until restarted. */
  connectionClosed(connectionId: string): void {
    for (const shell of this.shells.values()) {
      if (shell.connectionId !== connectionId) continue;
      const host = shell.process;
      shell.process = undefined;
      host?.close();
      shell.cursors.closeAll();
      shell.streams.closeAll();
      shell.sessions.closeAll();
      this.setStatus(shell, 'closed');
    }
  }

  /** How many shells are running an input now (an update waits for them, or stops them). */
  runningInputs(): number {
    return [...this.shells.values()].filter((shell) => shell.running !== undefined).length;
  }

  /** Ends every shell: the window that showed them reloaded or closed, or the app quits. */
  closeAll(): void {
    if (this.shells.size === 0) return;
    const count = this.shells.size;
    for (const shell of this.shells.values()) {
      shell.process?.close();
      shell.cursors.closeAll();
      shell.streams.closeAll();
      shell.sessions.closeAll();
    }
    this.shells.clear();
    this.options.logger.info('shell.closed_all', { count });
  }

  private requireConnected(connectionId: string): void {
    if (!this.options.client(connectionId)) {
      throw new UserFacingError('NOT_CONNECTED', 'Connect to this connection first.');
    }
  }

  private async start(shell: Shell): Promise<void> {
    const generation = ++shell.generation;
    let host: ShellProcess;
    try {
      host = await this.options.startProcess({
        onEnded: (reason) => {
          if (shell.generation !== generation || reason === 'closed') return;
          if (this.shells.get(shell.id) !== shell) return;
          shell.process = undefined;
          this.setStatus(shell, 'crashed');
        },
      });
    } catch (error: unknown) {
      if (!(error instanceof ShellProcessError)) throw error;
      this.options.logger.warn('shell.start_failed');
      if (this.shells.get(shell.id) === shell) this.setStatus(shell, 'crashed');
      throw new UserFacingError('UNAVAILABLE', 'The shell could not start. Try again.');
    }
    // Closed, restarted again, or its connection closed while it started.
    if (shell.generation !== generation || this.shells.get(shell.id) !== shell) {
      host.close();
      return;
    }
    if (!this.options.client(shell.connectionId)) {
      host.close();
      this.setStatus(shell, 'closed');
      throw new UserFacingError('NOT_CONNECTED', 'Connect to this connection first.');
    }
    shell.process = host;
    this.setStatus(shell, 'idle');
  }

  private setStatus(shell: Shell, status: ShellStatus): void {
    if (shell.status === status) return;
    shell.status = status;
    this.sendStatus(shell);
  }

  private sendStatus(shell: Shell): void {
    this.options.sendStatus({ shellId: shell.id, status: shell.status, database: shell.database });
  }
}
