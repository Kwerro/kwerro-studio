// SPDX-License-Identifier: GPL-3.0-or-later

import releaseAsyncify from '@jitl/quickjs-wasmfile-release-asyncify';
import {
  newQuickJSAsyncWASMModuleFromVariant,
  newVariant,
  type QuickJSAsyncContext,
  type QuickJSAsyncRuntime,
  type QuickJSHandle,
} from 'quickjs-emscripten-core';
import { randomBytes } from 'node:crypto';
import prelude from 'virtual:burrowly-shell-prelude';
import {
  SHELL_CALLS_MAX_PENDING,
  SHELL_GLOBALS_MAX,
  ShellDisplaySchema,
  type ShellCallReply,
  type ShellError,
  type ShellNotice,
  type ShellOutcome,
  type ShellStopReason,
} from '@burrowly/shared/shell';
import { topLevelDeclarations } from './declarations';

/*
 * The shell's JavaScript engine: QuickJS compiled to WebAssembly, so user
 * code has no Node.js, Electron or host access beyond the functions the
 * prelude defines. Each shell has one runtime and one context, so variables
 * persist from one input to the next.
 *
 * Limits:
 * - Memory: each session gets its own WebAssembly memory with a maximum, so
 *   allocation fails there and QuickJS reports "out of memory". (QuickJS's own
 *   `setMemoryLimit` does not hold in this build.) Running out restarts the
 *   session, because what filled the memory is still reachable.
 * - Stack: below the host thread's own, so deep recursion is a catchable
 *   error rather than a crash.
 * - Time: an interrupt check stops busy code on Stop or at the time limit.
 *   The stop flag is shared memory, so the host thread sets it while this
 *   thread runs JavaScript.
 *
 * Database calls: the prelude's `callSync` is asyncified, so QuickJS waits for
 * main's answer as if the call were synchronous. That works only while the
 * engine runs code through an async evaluation (the input, and showing its
 * value); code run from the job queue (after an `await`) cannot suspend, so
 * there the prelude uses `callAsync`, which returns a promise, and the engine
 * waits for such calls before it reports the outcome.
 *
 * A session is never freed piece by piece: QuickJS aborts when a runtime is
 * freed after an interrupted job, or while host functions are still
 * reachable. Ending one drops its WebAssembly instance and memory instead.
 */

export const DEFAULT_MEMORY_LIMIT_BYTES = 256 * 1024 * 1024;
const WASM_PAGE_BYTES = 64 * 1024;
/** The memory a session starts with; it grows up to the limit. */
const INITIAL_MEMORY_BYTES = 16 * 1024 * 1024;
/**
 * QuickJS's own stack limit. It must overflow before the thread's: once V8
 * has optimized the engine, 256 KB of it takes 1.5 to 2 MB of the thread's
 * stack (measured with `--no-liftoff`), so the worker gets 8 MB (host.ts).
 * A thread overflow instead ends the worker, which main reports as a crash.
 */
export const DEFAULT_MAX_STACK_BYTES = 256 * 1024;
const FILENAME = 'input.js';
/** The most random bytes the prelude may ask for at once (ids need 5, UUIDs 16). */
const MAX_RANDOM_BYTES = 64;
const POSITION = new RegExp(`${FILENAME.replace('.', '\\.')}:(\\d+)(?::(\\d+))?`);
/** `use <db>` and `show <what>`: shell words, not JavaScript, turned into calls. */
const SHELL_WORDS = /^\s*(use|show)\s+([^\s;]+)\s*;?\s*$/;
/** A global name the editor may offer: an identifier, not too long. */
const GLOBAL_NAME = /^[A-Za-z_$][\w$]{0,199}$/;
/** `help` alone shows the shell's help, as `help()` does. */
const HELP_WORD = /^\s*help\s*;?\s*$/;

export interface ShellEngineOptions {
  /** The engine's WebAssembly file. */
  wasm: Uint8Array;
  /** Shared with the host thread: non-zero asks the running evaluation to stop. */
  stopFlag: Int32Array;
  memoryLimitBytes?: number;
  /** QuickJS's stack limit; tests on a thread with a smaller stack lower it. */
  maxStackBytes?: number;
  now?: () => number;
}

export interface EvaluateOptions {
  timeLimitMs: number;
  /** The shell's database, which `db` starts at until `use` changes it. */
  database: string;
  onPrint: (text: string) => void;
  /** Sends a database call to main; the operation is the prelude's, unchecked here. */
  onCall: (operation: unknown) => Promise<ShellCallReply>;
}

export interface EvaluationReport {
  outcome: ShellOutcome;
  notice?: ShellNotice;
}

/** Text that a script may read as a call of a function named `await`. */
const AWAIT_PARENTHESES = /\bawait\s*\(/;

/** How an input is run: as typed, or wrapped because it uses top-level `await`. */
interface Plan {
  source: string;
  /** Lines added before the input, taken off error positions. */
  lineOffset: number;
  notice?: ShellNotice;
}

interface Session {
  runtime: QuickJSAsyncRuntime;
  context: QuickJSAsyncContext;
  /** The bridge object the prelude fills in (`display`). */
  bridge: QuickJSHandle;
}

const noCalls = (): Promise<ShellCallReply> =>
  Promise.resolve(failedCall('There is no input running.'));

function failedCall(message: string): ShellCallReply {
  return { ok: false, error: { name: 'BurrowlyError', message } };
}

export class ShellEngine {
  /** Set by `create`, and again after running out of memory. */
  private session!: Session;
  private interrupted: ShellStopReason | undefined;
  /** Names inputs declared at their top level, which the global object does not list. */
  private readonly declared = new Set<string>();
  private deadline = Number.POSITIVE_INFINITY;
  private onPrint: (text: string) => void = () => undefined;
  private onCall: (operation: unknown) => Promise<ShellCallReply> = noCalls;
  /** Whether running code may suspend for a call: only inside an async evaluation. */
  private suspendable = false;
  /** Calls made with `callAsync` that main has not answered yet. */
  private readonly pending = new Set<Promise<void>>();
  /** Counts evaluations, so a late answer to an earlier one is dropped. */
  private generation = 0;
  private readonly now: () => number;

  private constructor(
    private readonly wasmModule: WebAssembly.Module,
    private readonly options: ShellEngineOptions,
  ) {
    this.now = options.now ?? Date.now;
  }

  static async create(options: ShellEngineOptions): Promise<ShellEngine> {
    const wasmModule = await WebAssembly.compile(options.wasm);
    const engine = new ShellEngine(wasmModule, options);
    engine.session = await engine.newSession();
    return engine;
  }

  async evaluate(
    code: string,
    { timeLimitMs, database, onPrint, onCall }: EvaluateOptions,
  ): Promise<EvaluationReport> {
    Atomics.store(this.options.stopFlag, 0, 0);
    this.interrupted = undefined;
    this.deadline = this.now() + timeLimitMs;
    this.onPrint = onPrint;
    this.onCall = onCall;
    this.generation += 1;
    this.session.context
      .newString(database)
      .consume((name) => this.session.context.setProp(this.session.bridge, 'database', name));
    try {
      const plan = this.plan(code);
      if ('error' in plan) return { outcome: { kind: 'error', error: plan.error } };
      // Run as a script, its top-level declarations stay: the editor completes them.
      if (plan.source === code) {
        for (const name of topLevelDeclarations(code)) this.declared.add(name);
      }
      let outcome = await this.run(plan);
      if (outcome.kind === 'stopped' && outcome.reason === 'memory') {
        this.session = await this.newSession();
        this.declared.clear();
        outcome = { ...outcome, restarted: true };
      }
      return plan.notice ? { outcome, notice: plan.notice } : { outcome };
    } finally {
      this.onPrint = () => undefined;
      this.onCall = noCalls;
      this.pending.clear();
      this.deadline = Number.POSITIVE_INFINITY;
    }
  }

  /**
   * For the editor, between evaluations: the shell's global names, and
   * whether `code` compiles the way an evaluation would try it. Nothing is
   * run: names are read without calling getters, and code is only compiled.
   */
  inspect(code?: string): { names: string[]; syntaxError?: ShellError } {
    const { context } = this.session;
    const names = new Set(this.declared);
    const own = context.getOwnPropertyNames(context.global, { strings: true });
    if (!own.error) {
      for (const handle of own.value) names.add(context.getString(handle));
      own.value.dispose();
    } else {
      own.error.dispose();
    }
    const listed = [...names]
      .filter((name) => GLOBAL_NAME.test(name) && !name.startsWith('__burrowly'))
      .sort()
      .slice(0, SHELL_GLOBALS_MAX);
    if (code === undefined || code.trim() === '') return { names: listed };
    const plan = this.plan(code);
    return 'error' in plan ? { names: listed, syntaxError: plan.error } : { names: listed };
  }

  private async newSession(): Promise<Session> {
    const limit = this.options.memoryLimitBytes ?? DEFAULT_MEMORY_LIMIT_BYTES;
    const wasmMemory = new WebAssembly.Memory({
      initial: Math.min(INITIAL_MEMORY_BYTES, limit) / WASM_PAGE_BYTES,
      maximum: limit / WASM_PAGE_BYTES,
    });
    const module = await newQuickJSAsyncWASMModuleFromVariant(
      newVariant(releaseAsyncify, { wasmModule: this.wasmModule, wasmMemory }),
    );
    const runtime = module.newRuntime();
    runtime.setMaxStackSize(this.options.maxStackBytes ?? DEFAULT_MAX_STACK_BYTES);
    runtime.setInterruptHandler(() => {
      if (Atomics.load(this.options.stopFlag, 0) !== 0) this.interrupted = 'stop';
      else if (this.now() > this.deadline) this.interrupted = 'timeLimit';
      return this.interrupted !== undefined;
    });
    const context = runtime.newContext();
    const bridge = context.newObject();
    const print = context.newFunction('print', (text) => {
      this.onPrint(text ? context.getString(text) : '');
    });
    const random = context.newFunction('random', (count) => {
      const bytes = count ? context.getNumber(count) : 0;
      if (!Number.isInteger(bytes) || bytes < 1 || bytes > MAX_RANDOM_BYTES) {
        throw new RangeError('random() takes 1 to 64 bytes.');
      }
      return context.newString(randomBytes(bytes).toString('hex'));
    });
    const callSync = context.newAsyncifiedFunction('callSync', async (request) => {
      const reply = await this.call(context.getString(request));
      return context.newString(reply);
    });
    const callAsync = context.newFunction('callAsync', (request) =>
      this.callLater(context, context.getString(request)),
    );
    const canSuspend = context.newFunction('canSuspend', () =>
      this.suspendable ? context.true : context.false,
    );
    for (const [name, fn] of [
      ['print', print],
      ['random', random],
      ['callSync', callSync],
      ['callAsync', callAsync],
      ['canSuspend', canSuspend],
    ] as const) {
      context.setProp(bridge, name, fn);
      fn.dispose();
    }
    context.setProp(context.global, '__burrowlyHost', bridge);
    const result = context.evalCode(prelude, 'prelude.js', { type: 'global' });
    if (result.error) {
      const failure: unknown = context.dump(result.error);
      result.error.dispose();
      throw new Error(`The shell prelude failed: ${JSON.stringify(failure)}`);
    }
    result.value.dispose();
    return { runtime, context, bridge };
  }

  /**
   * Runs the input as a script, so its declarations persist. A script cannot
   * use top-level `await`; an input that does runs as an async expression (its
   * value is awaited) or, failing that, as an async function body, whose
   * declarations stay in that input.
   */
  private plan(code: string): Plan | { error: ShellError } {
    // `help` alone compiles (to the function), so it is turned into a call first.
    if (HELP_WORD.test(code)) return { source: 'help()', lineOffset: 0 };
    const asScript = this.compileError(code);
    if (!asScript && !this.awaitsInParentheses(code)) return { source: code, lineOffset: 0 };
    const words = SHELL_WORDS.exec(code);
    if (words?.[1] && words[2]) {
      return { source: `${words[1]}(${JSON.stringify(words[2])})`, lineOffset: 0 };
    }
    if (/\bawait\b/.test(code)) {
      const expression = code.replace(/[\s;]+$/, '');
      const asExpression = `(async () => (\n${expression}\n))()`;
      if (!this.compileError(asExpression)) return { source: asExpression, lineOffset: 1 };
      const asBody = `(async () => {\n${code}\n})()`;
      if (!this.compileError(asBody)) {
        return { source: asBody, lineOffset: 1, notice: 'localDeclarations' };
      }
    }
    return asScript ? { error: asScript } : { source: code, lineOffset: 0 };
  }

  /**
   * Whether `await (x)` at the top level of an input means await: a script
   * compiles it as a call of a function named `await`. A class's static block
   * refuses that name, but only outside functions, and in no string or method
   * name, so what fails there has an `await` that a script would misread.
   * Nothing here runs; the block is only compiled.
   */
  private awaitsInParentheses(code: string): boolean {
    return AWAIT_PARENTHESES.test(code) && !!this.compileError(`(class { static {\n${code}\n} })`);
  }

  private compileError(source: string): ShellError | undefined {
    const { context } = this.session;
    const result = context.evalCode(source, FILENAME, { type: 'global', compileOnly: true });
    if (!result.error) {
      result.value.dispose();
      return undefined;
    }
    try {
      return this.errorFrom(result.error, 0);
    } finally {
      result.error.dispose();
    }
  }

  private async run(plan: Plan): Promise<ShellOutcome> {
    const { context, runtime } = this.session;
    const result = await this.evalSuspendable(plan.source, FILENAME);
    if (result.error) return this.failure(result.error, plan.lineOffset);

    let value = result.value;
    try {
      let state = context.getPromiseState(value);
      // A promise settles only through jobs: run them until it does, or until
      // none are left and no call is waiting for main.
      while (state.type === 'pending') {
        const jobs = runtime.executePendingJobs();
        if (jobs.error) return this.failure(jobs.error, plan.lineOffset);
        if (jobs.value === 0) {
          if (this.pending.size === 0) break;
          await Promise.race(this.pending);
        }
        state = context.getPromiseState(value);
      }
      if (this.interrupted) return this.stopped(this.interrupted);
      if (state.type === 'rejected') return this.failure(state.error, plan.lineOffset);
      if (state.type === 'fulfilled' && !state.notAPromise) {
        value.dispose();
        value = state.value;
      }
      if (state.type === 'pending') {
        return { kind: 'value', display: { type: 'text', text: 'Promise { <pending> }' } };
      }
      return await this.display(value);
    } finally {
      value.dispose();
    }
  }

  /** Runs code so that database calls in it can wait for main. */
  private async evalSuspendable(source: string, filename: string) {
    this.suspendable = true;
    try {
      return await this.session.context.evalCodeAsync(source, filename, { type: 'global' });
    } finally {
      this.suspendable = false;
    }
  }

  /**
   * Shows a value through the prelude, which may read from main (a cursor's
   * first documents), so it runs as an async evaluation too.
   */
  private async display(value: QuickJSHandle): Promise<ShellOutcome> {
    const { context, bridge } = this.session;
    context.setProp(bridge, 'value', value);
    const result = await this.evalSuspendable('__burrowlyShow()', 'display.js');
    context.setProp(bridge, 'value', context.undefined);
    if (result.error) return this.failure(result.error, 0);
    const shown = result.value.consume((handle) => this.readDisplay(handle));
    if (shown === 'none') return { kind: 'none' };
    const display = ShellDisplaySchema.safeParse(shown);
    if (!display.success) {
      return {
        kind: 'error',
        error: { name: 'InternalError', message: 'The value could not be shown.' },
      };
    }
    return { kind: 'value', display: display.data };
  }

  /**
   * The prelude's display object, read field by field (rather than dumped as
   * JSON, which would copy a large result once more inside the engine).
   */
  private readDisplay(handle: QuickJSHandle): unknown {
    const { context } = this.session;
    if (context.typeof(handle) !== 'object') return 'none';
    const field = (key: string): string | number | boolean | undefined =>
      context.getProp(handle, key).consume((item) => {
        const type = context.typeof(item);
        if (type === 'string') return context.getString(item);
        if (type === 'boolean') return context.dump(item) === true;
        return type === 'number' ? context.getNumber(item) : undefined;
      });
    const type = field('type');
    if (type === 'text') return { type, text: field('text') };
    const [shown, total, more] = [field('shown'), field('total'), field('more')];
    const explain = field('explain');
    return {
      type,
      shape: field('shape'),
      ejson: field('ejson'),
      ...(shown === undefined ? {} : { cutShort: { shown, total } }),
      ...(more === true ? { more } : {}),
      ...(explain === undefined ? {} : { explain }),
    };
  }

  /** Sends a call to main; the answer is JSON for the prelude, an error reply if anything fails. */
  private async call(request: string): Promise<string> {
    // A stopped input sends nothing more; its JavaScript stops at the next interrupt check.
    if (Atomics.load(this.options.stopFlag, 0) !== 0 || this.now() > this.deadline) {
      return JSON.stringify(failedCall('The input was stopped.'));
    }
    let operation: unknown;
    try {
      operation = JSON.parse(request);
    } catch {
      return JSON.stringify(failedCall('The call could not be read.'));
    }
    try {
      return JSON.stringify(await this.onCall(operation));
    } catch {
      return JSON.stringify(failedCall('The call did not reach the database.'));
    }
  }

  /** `callAsync`: a QuickJS promise that settles when main answers (dropped if the input ended). */
  private callLater(context: QuickJSAsyncContext, request: string): QuickJSHandle {
    const deferred = context.newPromise();
    if (this.pending.size >= SHELL_CALLS_MAX_PENDING) {
      context
        .newError({ name: 'Error', message: 'Too many database calls are waiting at once.' })
        .consume((error) => deferred.reject(error));
      return deferred.handle;
    }
    const generation = this.generation;
    const settled: Promise<void> = this.call(request).then((reply) => {
      this.pending.delete(settled);
      if (generation !== this.generation || this.session.context !== context) return;
      context.newString(reply).consume((text) => deferred.resolve(text));
    });
    this.pending.add(settled);
    return deferred.handle;
  }

  /** Calls one of the prelude's functions on the bridge with a value. */
  private callBridge(name: 'display' | 'text', value: QuickJSHandle) {
    const { context, bridge } = this.session;
    const fn = context.getProp(bridge, name);
    try {
      return context.callFunction(fn, context.undefined, value);
    } finally {
      fn.dispose();
    }
  }

  /** The outcome for a thrown value; disposes it. */
  private failure(thrown: QuickJSHandle, lineOffset: number): ShellOutcome {
    try {
      // Stop and the time limit also fail a call waiting for main, which may throw
      // before the interrupt check runs.
      if (!this.interrupted && Atomics.load(this.options.stopFlag, 0) !== 0) {
        this.interrupted = 'stop';
      } else if (!this.interrupted && this.now() > this.deadline) {
        this.interrupted = 'timeLimit';
      }
      if (this.interrupted) return this.stopped(this.interrupted);
      const error = this.errorFrom(thrown, lineOffset);
      if (error.name === 'InternalError' && error.message === 'out of memory') {
        return this.stopped('memory');
      }
      return { kind: 'error', error };
    } finally {
      thrown.dispose();
    }
  }

  private stopped(reason: ShellStopReason): ShellOutcome {
    if (reason === 'memory') return { kind: 'stopped', reason, restarted: false };
    // Leave no job of the stopped input behind: with the flag still set, each is interrupted.
    Atomics.store(this.options.stopFlag, 0, 1);
    this.session.runtime.executePendingJobs().dispose();
    return { kind: 'stopped', reason, restarted: false };
  }

  private errorFrom(thrown: QuickJSHandle, lineOffset: number): ShellError {
    const { context } = this.session;
    const isError =
      context.typeof(thrown) === 'object' &&
      context.getProp(thrown, 'message').consume((message) => context.typeof(message) === 'string');
    if (!isError) return { name: 'Uncaught', message: this.textOf(thrown) };
    const read = (key: string): string =>
      context
        .getProp(thrown, key)
        .consume((handle) =>
          context.typeof(handle) === 'string' ? context.getString(handle) : '',
        );
    const error: ShellError = { name: read('name') || 'Error', message: read('message') };
    const match = POSITION.exec(read('stack'));
    const line = match ? Number(match[1]) - lineOffset : 0;
    if (line >= 1) {
      error.line = line;
      if (match?.[2]) error.column = Number(match[2]);
    }
    return error;
  }

  /** A thrown value that is not an error, as the prelude shows it. */
  private textOf(thrown: QuickJSHandle): string {
    const result = this.callBridge('text', thrown);
    if (result.error) {
      result.error.dispose();
      return '[value that cannot be shown]';
    }
    return result.value.consume((text) =>
      this.session.context.typeof(text) === 'string' ? this.session.context.getString(text) : '',
    );
  }
}
