// SPDX-License-Identifier: GPL-3.0-or-later

import { Worker, type WorkerOptions } from 'node:worker_threads';
import { ShellHostRequestSchema, type ShellHostMessage } from '@burrowly/shared/shell';
import type { ShellWorkerData } from './worker';

/*
 * A shell host relays between main and its worker thread. It keeps the stop
 * flag the worker's engine checks while user code runs, and sets it when main
 * asks to stop the evaluation that is running. It holds no database access
 * and no credentials: the worker's database calls go to main, and main's
 * replies to the running evaluation come back to the worker.
 */

export interface HostPort {
  postMessage(message: ShellHostMessage): void;
  onMessage(listener: (message: unknown) => void): void;
}

export interface ShellHostOptions {
  port: HostPort;
  workerPath: string;
  wasmPath: string;
  /** Called when the worker fails; the host process should then exit. */
  onFatal: () => void;
  createWorker?: (path: string, options: WorkerOptions) => Worker;
}

/**
 * The worker's stack, set rather than left to Node's default: QuickJS's stack
 * limit must be reached first, and optimized code needs up to 2 MB for it
 * (see DEFAULT_MAX_STACK_BYTES in engine.ts).
 */
export const WORKER_STACK_MB = 8;

export function runShellHost(options: ShellHostOptions): void {
  const { port, workerPath, wasmPath, onFatal } = options;
  const stopFlag = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const flag = new Int32Array(stopFlag);
  const workerData: ShellWorkerData = { wasmPath, stopFlag };
  const worker = (
    options.createWorker ?? ((path, workerOptions) => new Worker(path, workerOptions))
  )(workerPath, { workerData, resourceLimits: { stackSizeMb: WORKER_STACK_MB } });
  let running: string | undefined;

  worker.on('message', (message: ShellHostMessage) => {
    if (message.type === 'result' && message.evaluationId === running) running = undefined;
    port.postMessage(message);
  });
  worker.on('error', onFatal);
  worker.on('exit', onFatal);

  port.onMessage((raw) => {
    const parsed = ShellHostRequestSchema.safeParse(raw);
    if (!parsed.success) return;
    const request = parsed.data;
    if (request.type === 'stop') {
      if (request.evaluationId === running) Atomics.store(flag, 0, 1);
      return;
    }
    if (request.type === 'reply') {
      if (request.evaluationId === running) worker.postMessage(request);
      return;
    }
    if (request.type === 'inspect') {
      // The engine is busy, or suspended in a call: answered here, with nothing.
      if (running) port.postMessage({ type: 'inspected', requestId: request.requestId, names: [] });
      else worker.postMessage(request);
      return;
    }
    // Main sends one evaluation at a time; a second while one runs is ignored.
    if (running) return;
    running = request.evaluationId;
    Atomics.store(flag, 0, 0);
    worker.postMessage(request);
  });
}
