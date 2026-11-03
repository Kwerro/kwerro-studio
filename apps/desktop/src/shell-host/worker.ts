// SPDX-License-Identifier: GPL-3.0-or-later

import { readFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import type { ShellCallReply, ShellHostMessage, ShellHostRequest } from '@burrowly/shared/shell';
import { ShellEngine } from './engine';
import { PrintBatcher } from './print-batcher';

/*
 * The worker thread of a shell host. It runs QuickJS, so the host's own
 * thread stays free to receive Stop and set the shared stop flag while user
 * code runs. One evaluation runs at a time; the host sends the next only
 * after this one's result. Database calls go to main through the host, and
 * main's replies come back the same way.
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

/** Calls of the running evaluation waiting for main, by id. */
const waiting = new Map<number, (reply: ShellCallReply) => void>();
let nextCallId = 0;

function evaluate(request: Extract<ShellHostRequest, { type: 'evaluate' }>): void {
  const { evaluationId, code, timeLimitMs, database } = request;
  const printed = new PrintBatcher({
    send: (lines, dropped) => post({ type: 'print', evaluationId, lines, dropped }),
  });
  const onCall = (operation: unknown): Promise<ShellCallReply> => {
    // Output printed before the call reaches the renderer before its result.
    printed.flush();
    const callId = nextCallId++;
    return new Promise((resolve) => {
      waiting.set(callId, resolve);
      post({ type: 'call', evaluationId, callId, operation });
    });
  };
  void engine
    .then((shell) =>
      shell.evaluate(code, {
        timeLimitMs,
        database,
        onPrint: (text) => printed.add(text),
        onCall,
      }),
    )
    .then(({ outcome, notice }) => {
      waiting.clear();
      printed.flush();
      post({ type: 'result', evaluationId, outcome, ...(notice ? { notice } : {}) });
    });
}

port.on('message', (request: Exclude<ShellHostRequest, { type: 'stop' }>) => {
  if (request.type === 'evaluate') {
    evaluate(request);
    return;
  }
  if (request.type === 'inspect') {
    // The host sends it only between evaluations; it compiles, and runs nothing.
    void engine.then((shell) =>
      post({ type: 'inspected', requestId: request.requestId, ...shell.inspect(request.code) }),
    );
    return;
  }
  const resolve = waiting.get(request.callId);
  waiting.delete(request.callId);
  resolve?.(request.reply);
});

void engine.then(() => post({ type: 'ready' }));
