// SPDX-License-Identifier: GPL-3.0-or-later

import { readFileSync } from 'node:fs';
import type { ShellCallReply, ShellEndReason, ShellHostRequest } from '@burrowly/shared';
import { quickjsWasmPath } from '../../../../../packages/shell/tooling/vite-plugin';
import { ShellEngine } from '../../shell-host/engine';
import type { Logger } from '../logger';
import { ShellProcess, type ShellChild } from './shell-process';

/*
 * For integration tests: a shell host in the test's own process, the real
 * engine behind the host protocol. Busy JavaScript blocks this thread, so
 * Stop cannot reach it while it runs; shell-stop.integration.test.ts uses the
 * worker thread instead.
 */

const wasm = readFileSync(quickjsWasmPath());

class EngineChild implements ShellChild {
  private listener: (message: unknown) => void = () => undefined;
  private readonly waiting = new Map<number, (reply: ShellCallReply) => void>();
  private nextCall = 0;

  constructor(
    private readonly engine: ShellEngine,
    private readonly stopFlag: Int32Array,
    private readonly tap: EngineTap,
  ) {}

  postMessage(message: ShellHostRequest): void {
    this.tap('toHost', message);
    if (message.type === 'stop') {
      Atomics.store(this.stopFlag, 0, 1);
      return;
    }
    if (message.type === 'reply') {
      this.waiting.get(message.callId)?.(message.reply);
      this.waiting.delete(message.callId);
      return;
    }
    if (message.type === 'inspect') {
      const answer = this.engine.inspect(message.code);
      queueMicrotask(() =>
        this.listener({ type: 'inspected', requestId: message.requestId, ...answer }),
      );
      return;
    }
    const { evaluationId, code, timeLimitMs, database } = message;
    Atomics.store(this.stopFlag, 0, 0);
    void this.engine
      .evaluate(code, {
        timeLimitMs,
        database,
        onPrint: (text) =>
          this.listener({ type: 'print', evaluationId, lines: [text], dropped: 0 }),
        onCall: (operation) =>
          new Promise((resolve) => {
            const callId = this.nextCall++;
            this.waiting.set(callId, resolve);
            this.listener({ type: 'call', evaluationId, callId, operation });
          }),
      })
      .then(({ outcome, notice }) =>
        this.listener({ type: 'result', evaluationId, outcome, ...(notice && { notice }) }),
      );
  }
  onMessage(listener: (message: unknown) => void): void {
    this.listener = (message) => {
      this.tap('fromHost', message);
      listener(message);
    };
    queueMicrotask(() => this.listener({ type: 'ready' }));
  }
  onExit(): void {}
  kill(): void {}
}

/** Sees every message that crosses between main and the host. */
export type EngineTap = (direction: 'toHost' | 'fromHost', message: unknown) => void;

/** Starts a ShellProcess on an in-process engine, as ShellService's `startProcess`. */
export async function startEngineHost(
  logger: Logger,
  onEnded?: (reason: ShellEndReason) => void,
  tap: EngineTap = () => undefined,
): Promise<ShellProcess> {
  const stopFlag = new Int32Array(new SharedArrayBuffer(4));
  const engine = await ShellEngine.create({ wasm, stopFlag });
  return ShellProcess.start({
    fork: () => new EngineChild(engine, stopFlag, tap),
    logger,
    ...(onEnded && { onEnded }),
  });
}
