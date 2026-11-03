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
  ShellDisplaySchema,
  type ShellError,
  type ShellNotice,
  type ShellOutcome,
  type ShellStopReason,
} from '@burrowly/shared/shell';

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
 * A session is never freed piece by piece: QuickJS aborts when a runtime is
 * freed after an interrupted job, or while host functions are still
 * reachable. Ending one drops its WebAssembly instance and memory instead.
 */

export const DEFAULT_MEMORY_LIMIT_BYTES = 256 * 1024 * 1024;
const WASM_PAGE_BYTES = 64 * 1024;
/** The memory a session starts with; it grows up to the limit. */
const INITIAL_MEMORY_BYTES = 16 * 1024 * 1024;
/** Above about 512 KB the host thread's stack overflows before QuickJS notices. */
const MAX_STACK_BYTES = 256 * 1024;
const FILENAME = 'input.js';
/** The most random bytes the prelude may ask for at once (ids need 5, UUIDs 16). */
const MAX_RANDOM_BYTES = 64;
const POSITION = new RegExp(`${FILENAME.replace('.', '\\.')}:(\\d+)(?::(\\d+))?`);

export interface ShellEngineOptions {
  /** The engine's WebAssembly file. */
  wasm: Uint8Array;
  /** Shared with the host thread: non-zero asks the running evaluation to stop. */
  stopFlag: Int32Array;
  memoryLimitBytes?: number;
  now?: () => number;
}

export interface EvaluateOptions {
  timeLimitMs: number;
  onPrint: (text: string) => void;
}

export interface EvaluationReport {
  outcome: ShellOutcome;
  notice?: ShellNotice;
}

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

export class ShellEngine {
  /** Set by `create`, and again after running out of memory. */
  private session!: Session;
  private interrupted: ShellStopReason | undefined;
  private deadline = Number.POSITIVE_INFINITY;
  private onPrint: (text: string) => void = () => undefined;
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
    { timeLimitMs, onPrint }: EvaluateOptions,
  ): Promise<EvaluationReport> {
    Atomics.store(this.options.stopFlag, 0, 0);
    this.interrupted = undefined;
    this.deadline = this.now() + timeLimitMs;
    this.onPrint = onPrint;
    try {
      const plan = this.plan(code);
      if ('error' in plan) return { outcome: { kind: 'error', error: plan.error } };
      let outcome = await this.run(plan);
      if (outcome.kind === 'stopped' && outcome.reason === 'memory') {
        this.session = await this.newSession();
        outcome = { ...outcome, restarted: true };
      }
      return plan.notice ? { outcome, notice: plan.notice } : { outcome };
    } finally {
      this.onPrint = () => undefined;
      this.deadline = Number.POSITIVE_INFINITY;
    }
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
    runtime.setMaxStackSize(MAX_STACK_BYTES);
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
    for (const [name, fn] of [
      ['print', print],
      ['random', random],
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
    const asScript = this.compileError(code);
    if (!asScript) return { source: code, lineOffset: 0 };
    if (/\bawait\b/.test(code)) {
      const expression = code.replace(/[\s;]+$/, '');
      const asExpression = `(async () => (\n${expression}\n))()`;
      if (!this.compileError(asExpression)) return { source: asExpression, lineOffset: 1 };
      const asBody = `(async () => {\n${code}\n})()`;
      if (!this.compileError(asBody)) {
        return { source: asBody, lineOffset: 1, notice: 'localDeclarations' };
      }
    }
    return { error: asScript };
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
    const result = await context.evalCodeAsync(plan.source, FILENAME, { type: 'global' });
    if (result.error) return this.failure(result.error, plan.lineOffset);

    let value = result.value;
    try {
      let state = context.getPromiseState(value);
      // A promise settles only through jobs: run them until it does or none are left.
      while (state.type === 'pending') {
        const jobs = runtime.executePendingJobs();
        if (jobs.error) return this.failure(jobs.error, plan.lineOffset);
        if (jobs.value === 0) break;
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
      return this.display(value);
    } finally {
      value.dispose();
    }
  }

  private display(value: QuickJSHandle): ShellOutcome {
    const result = this.callBridge('display', value);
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
    const field = (key: string): string | number | undefined =>
      context.getProp(handle, key).consume((item) => {
        const type = context.typeof(item);
        if (type === 'string') return context.getString(item);
        return type === 'number' ? context.getNumber(item) : undefined;
      });
    const type = field('type');
    if (type === 'text') return { type, text: field('text') };
    const [shown, total] = [field('shown'), field('total')];
    return {
      type,
      shape: field('shape'),
      ejson: field('ejson'),
      ...(shown === undefined ? {} : { cutShort: { shown, total } }),
    };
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
