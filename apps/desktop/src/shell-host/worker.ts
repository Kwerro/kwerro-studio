// SPDX-License-Identifier: GPL-3.0-or-later

import { readFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import type { ShellHostMessage, ShellHostRequest } from '@burrowly/shared/shell';
import { ShellEngine } from './engine';
import { PrintBatcher } from './print-batcher';

/*
 * The worker thread of a shell host. It runs QuickJS, so the host's own
 * thread stays free to receive Stop and set the shared stop flag while user
 * code runs. One evaluation runs at a time; the host sends the next only
 * after this one's result.
 */

export interface ShellWorkerData {
  wasmPath: string;
  stopFlag: SharedArrayBuffer;
}

const { wasmPath, stopFlag } = workerData as ShellWorkerData;
const port = parentPort;
if (!port) throw new Error('The shell worker must run in a worker thread.');

const post = (message: ShellHostMessage): void => port.postMessage(message);

const engine = ShellEngine.create({
  wasm: readFileSync(wasmPath),
  stopFlag: new Int32Array(stopFlag),
});

port.on('message', (request: Extract<ShellHostRequest, { type: 'evaluate' }>) => {
  const { evaluationId, code, timeLimitMs } = request;
  const printed = new PrintBatcher({
    send: (lines, dropped) => post({ type: 'print', evaluationId, lines, dropped }),
  });
  void engine
    .then((shell) => shell.evaluate(code, { timeLimitMs, onPrint: (text) => printed.add(text) }))
    .then(({ outcome, notice }) => {
      printed.flush();
      post({ type: 'result', evaluationId, outcome, ...(notice ? { notice } : {}) });
    });
});

void engine.then(() => post({ type: 'ready' }));
