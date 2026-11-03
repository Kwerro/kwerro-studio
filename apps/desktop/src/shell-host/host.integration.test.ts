// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, inject, it } from 'vitest';
import type { ShellHostMessage, ShellHostRequest } from '@burrowly/shared';
import { runShellHost } from './host';

/*
 * The host relay with the real, bundled worker in a worker thread (built by
 * test-worker-build.ts), so Stop crosses threads as it does in the app: this
 * thread sets the stop flag while the worker runs JavaScript.
 */

interface Harness {
  received: ShellHostMessage[];
  send(request: unknown): void;
  next(type: ShellHostMessage['type']): Promise<ShellHostMessage>;
  fatal: Promise<void>;
  terminate(): Promise<void>;
}

const harnesses: Harness[] = [];

function startHost(createWorker?: (path: string) => Worker): Harness {
  const received: ShellHostMessage[] = [];
  const waiters: Array<() => void> = [];
  let listener: (message: unknown) => void = () => undefined;
  let worker: Worker | undefined;
  let fatal!: () => void;
  const fatalPromise = new Promise<void>((resolve) => (fatal = resolve));
  runShellHost({
    port: {
      postMessage: (message) => {
        received.push(message);
        waiters.splice(0).forEach((wake) => wake());
      },
      onMessage: (callback) => (listener = callback),
    },
    workerPath: inject('shellWorkerPath'),
    wasmPath: inject('quickjsWasmPath'),
    onFatal: () => fatal(),
    createWorker: (path, options) => (worker = createWorker?.(path) ?? new Worker(path, options)),
  });
  let seen = 0;
  const harness: Harness = {
    received,
    send: (request) => listener(request),
    async next(type) {
      for (;;) {
        const index = received.findIndex((message, at) => at >= seen && message.type === type);
        if (index >= 0) {
          seen = index + 1;
          return received[index]!;
        }
        await new Promise<void>((wake) => waiters.push(wake));
      }
    },
    fatal: fatalPromise,
    terminate: async () => {
      await worker?.terminate();
    },
  };
  harnesses.push(harness);
  return harness;
}

function evaluate(host: Harness, code: string, timeLimitMs = 10_000): string {
  const evaluationId = randomUUID();
  const request: ShellHostRequest = { type: 'evaluate', evaluationId, code, timeLimitMs };
  host.send(request);
  return evaluationId;
}

async function result(host: Harness): Promise<Extract<ShellHostMessage, { type: 'result' }>> {
  return (await host.next('result')) as Extract<ShellHostMessage, { type: 'result' }>;
}

afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((harness) => harness.terminate()));
});

describe('shell host', () => {
  it('starts the engine and says it is ready', async () => {
    const host = startHost();
    expect(await host.next('ready')).toEqual({ type: 'ready' });
  });

  it('evaluates inputs in order, keeping variables, with printed lines before the result', async () => {
    const host = startHost();
    await host.next('ready');
    const first = evaluate(host, 'let count = 2; print("counting", count)');
    expect(await result(host)).toEqual({
      type: 'result',
      evaluationId: first,
      outcome: { kind: 'none' },
    });
    const second = evaluate(host, 'count * 21');
    expect(await result(host)).toEqual({
      type: 'result',
      evaluationId: second,
      outcome: { kind: 'value', text: '42' },
    });
    expect(host.received.map((message) => message.type)).toEqual([
      'ready',
      'print',
      'result',
      'result',
    ]);
    expect(host.received[1]).toEqual({ type: 'print', evaluationId: first, text: 'counting 2' });
  });

  it('stops busy code from another thread, keeping variables', async () => {
    const host = startHost();
    await host.next('ready');
    evaluate(host, 'let kept = "still here"');
    await result(host);
    const busy = evaluate(host, 'while (true) {}', 60_000);
    // Give the worker time to be inside the loop, then stop it from this thread.
    await new Promise((resolve) => setTimeout(resolve, 200));
    const stoppedAt = Date.now();
    host.send({ type: 'stop', evaluationId: busy });
    expect(await result(host)).toEqual({
      type: 'result',
      evaluationId: busy,
      outcome: { kind: 'stopped', reason: 'stop', restarted: false },
    });
    expect(Date.now() - stoppedAt).toBeLessThan(2_000);
    evaluate(host, 'kept');
    expect((await result(host)).outcome).toEqual({ kind: 'value', text: 'still here' });
  });

  it('ignores a stop for an evaluation that is not running', async () => {
    const host = startHost();
    await host.next('ready');
    host.send({ type: 'stop', evaluationId: randomUUID() });
    evaluate(host, '1 + 1');
    expect((await result(host)).outcome).toEqual({ kind: 'value', text: '2' });
  });

  it('ignores a second input while one runs, and requests that do not fit', async () => {
    const host = startHost();
    await host.next('ready');
    const slow = evaluate(host, 'let i = 0; while (i < 3e6) i++; i');
    evaluate(host, '"second"');
    host.send({ type: 'evaluate', code: 'missing fields' });
    host.send('not an object');
    const done = await result(host);
    expect(done).toEqual({
      type: 'result',
      evaluationId: slow,
      outcome: { kind: 'value', text: '3000000' },
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(host.received.filter((message) => message.type === 'result')).toHaveLength(1);
  });

  it('gives up when its worker exits', async () => {
    const host = startHost(() => new Worker('process.exit(3)', { eval: true }));
    await expect(host.fatal).resolves.toBeUndefined();
  });
});
