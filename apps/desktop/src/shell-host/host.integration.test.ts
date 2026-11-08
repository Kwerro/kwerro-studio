// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, inject, it } from 'vitest';
import type { ShellHostMessage, ShellHostRequest } from '@burrowly/shared/shell';
import { runShellHost, WORKER_STACK_MB } from './host';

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
  const request: ShellHostRequest = {
    type: 'evaluate',
    evaluationId,
    code,
    timeLimitMs,
    database: 'test',
  };
  host.send(request);
  return evaluationId;
}

async function result(host: Harness): Promise<Extract<ShellHostMessage, { type: 'result' }>> {
  return (await host.next('result')) as Extract<ShellHostMessage, { type: 'result' }>;
}

/*
 * Runs one input in the bundled worker inside a separate Node process started
 * with `--no-liftoff`, so V8 runs the engine optimized from the start, as it
 * does after a while under load: the case that takes the most stack. V8 flags
 * cannot be given to a worker, nor changed while this process runs.
 */
const OPTIMIZED_WORKER = `
const { Worker } = require('node:worker_threads');
const [workerPath, wasmPath, stackMb, code] = process.argv.slice(1);
const worker = new Worker(workerPath, {
  workerData: { wasmPath, stopFlag: new SharedArrayBuffer(4) },
  resourceLimits: { stackSizeMb: Number(stackMb) },
});
worker.on('error', (error) => { console.log(JSON.stringify({ crashed: error.name })); process.exit(0); });
worker.on('message', (message) => {
  if (message.type === 'ready') {
    worker.postMessage({ type: 'evaluate', evaluationId: 'e', code, timeLimitMs: 30000, database: 'test' });
  } else if (message.type === 'result') {
    console.log(JSON.stringify(message.outcome));
    process.exit(0);
  }
});
`;

async function runOptimized(code: string, stackMb: number): Promise<unknown> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      '--no-liftoff',
      '-e',
      OPTIMIZED_WORKER,
      inject('shellWorkerPath'),
      inject('quickjsWasmPath'),
      String(stackMb),
      code,
    ],
    { timeout: 60_000 },
  );
  return JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null');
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
      outcome: {
        kind: 'value',
        display: { type: 'data', shape: 'value', ejson: '{"$numberInt":"42"}' },
      },
    });
    expect(host.received.map((message) => message.type)).toEqual([
      'ready',
      'print',
      'result',
      'result',
    ]);
    expect(host.received[1]).toEqual({
      type: 'print',
      evaluationId: first,
      lines: ['counting 2'],
      dropped: 0,
    });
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
    expect((await result(host)).outcome).toEqual({
      kind: 'value',
      display: { type: 'data', shape: 'value', ejson: '"still here"' },
    });
  });

  it("turns runaway recursion into an error on the worker's stack, with optimized code", async () => {
    expect(
      await runOptimized('function down(n) { return down(n + 1) + 1 }\ndown(0)', WORKER_STACK_MB),
    ).toMatchObject({ kind: 'error', error: { name: 'InternalError', message: 'stack overflow' } });
  });

  it('inspects between inputs, and answers with nothing while one runs', async () => {
    const host = startHost();
    await host.next('ready');
    evaluate(host, 'let total = 0');
    await result(host);
    host.send({ type: 'inspect', requestId: 1, code: 'total +' });
    const inspected = await host.next('inspected');
    expect(inspected).toMatchObject({
      type: 'inspected',
      requestId: 1,
      names: expect.arrayContaining(['total', 'db']) as string[],
      syntaxError: { name: 'SyntaxError', line: 1 },
    });
    const busy = evaluate(host, 'while (true) {}', 60_000);
    await new Promise((resolve) => setTimeout(resolve, 100));
    host.send({ type: 'inspect', requestId: 2 });
    expect(await host.next('inspected')).toEqual({ type: 'inspected', requestId: 2, names: [] });
    host.send({ type: 'stop', evaluationId: busy });
    await result(host);
  });

  it('ignores a stop for an evaluation that is not running', async () => {
    const host = startHost();
    await host.next('ready');
    host.send({ type: 'stop', evaluationId: randomUUID() });
    evaluate(host, '1 + 1');
    expect((await result(host)).outcome).toMatchObject({
      display: { ejson: '{"$numberInt":"2"}' },
    });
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
      outcome: {
        kind: 'value',
        display: { type: 'data', shape: 'value', ejson: '{"$numberInt":"3000000"}' },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(host.received.filter((message) => message.type === 'result')).toHaveLength(1);
  });

  it('sends printed output in batches, keeping the newest lines within budget', async () => {
    const host = startHost();
    await host.next('ready');
    const evaluationId = evaluate(host, 'for (let i = 0; i < 25000; i++) print("line " + i)');
    await result(host);
    const batches = host.received.filter(
      (message): message is Extract<ShellHostMessage, { type: 'print' }> =>
        message.type === 'print',
    );
    expect(batches.every((batch) => batch.evaluationId === evaluationId)).toBe(true);
    const lines = batches.flatMap((batch) => batch.lines);
    const dropped = batches.reduce((total, batch) => total + batch.dropped, 0);
    expect(lines.length + dropped).toBe(25_000);
    expect(lines.at(-1)).toBe('line 24999');
    // Every batch arrives before the result.
    expect(host.received.at(-1)?.type).toBe('result');
  });

  it('keeps BSON values exact through the worker', async () => {
    const host = startHost();
    await host.next('ready');
    evaluate(
      host,
      '({ _id: ObjectId("64b7f0f0f0f0f0f0f0f0f0f0"), n: NumberLong("9223372036854775807"), ' +
        'd: NumberDecimal("0.1"), x: Double(2), at: ISODate("2026-11-03T00:00:00Z"), u: UUID("0f8f6a4e7b1c4c4e9a434c2e6f1d2b3a") })',
    );
    expect((await result(host)).outcome).toEqual({
      kind: 'value',
      display: {
        type: 'data',
        shape: 'document',
        ejson: JSON.stringify({
          _id: { $oid: '64b7f0f0f0f0f0f0f0f0f0f0' },
          n: { $numberLong: '9223372036854775807' },
          d: { $numberDecimal: '0.1' },
          x: { $numberDouble: '2.0' },
          at: { $date: { $numberLong: String(Date.UTC(2026, 10, 3)) } },
          u: { $binary: { base64: 'D49qTnscTE6aQ0wubx0rOg==', subType: '04' } },
        }),
      },
    });
  });

  it('gives up when its worker exits', async () => {
    const host = startHost(() => new Worker('process.exit(3)', { eval: true }));
    await expect(host.fatal).resolves.toBeUndefined();
  });

  it('sends database calls to main and gives the answers back to the running input', async () => {
    const host = startHost();
    await host.next('ready');
    const evaluationId = evaluate(host, 'print("before"); db.orders.countDocuments({}) + 1');
    const call = (await host.next('call')) as Extract<ShellHostMessage, { type: 'call' }>;
    expect(call).toMatchObject({ evaluationId, operation: { op: 'count', collection: 'orders' } });
    // What was printed before the call is sent first.
    expect(host.received.map((message) => message.type)).toEqual(['ready', 'print', 'call']);
    // A reply for another evaluation is not passed on.
    host.send({
      type: 'reply',
      evaluationId: randomUUID(),
      callId: call.callId,
      reply: { ok: true, ejson: '{"$numberInt":"1"}' },
    });
    host.send({
      type: 'reply',
      evaluationId,
      callId: call.callId,
      reply: { ok: true, ejson: '{"$numberInt":"41"}' },
    });
    expect((await result(host)).outcome).toEqual({
      kind: 'value',
      display: { type: 'data', shape: 'value', ejson: '{"$numberInt":"42"}' },
    });
  });

  it('stops an input whose call main answers with an error after Stop', async () => {
    const host = startHost();
    await host.next('ready');
    const evaluationId = evaluate(host, 'while (true) { try { db.x.findOne() } catch {} }');
    const call = (await host.next('call')) as Extract<ShellHostMessage, { type: 'call' }>;
    host.send({ type: 'stop', evaluationId });
    host.send({
      type: 'reply',
      evaluationId,
      callId: call.callId,
      reply: { ok: false, error: { name: 'BurrowlyError', message: 'Stopped.' } },
    });
    expect((await result(host)).outcome).toEqual({
      kind: 'stopped',
      reason: 'stop',
      restarted: false,
    });
  });
});
