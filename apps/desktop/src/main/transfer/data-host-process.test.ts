// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON } from 'mongodb';
import {
  DATA_CREDIT_WINDOW,
  type DataBatch,
  type DataHostMessage,
  type DataHostRequest,
} from '@burrowly/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { runDataHost, TaskFailure, type DataTask, type TaskContext } from '../../data-host/host';
import { FileFormatError } from '@burrowly/core';
import { makeLogger } from '../connections/test-helpers';
import { DataHostError, DataHostProcess, type DataChild } from './data-host-process';

const SummarySchema = z.strictObject({ count: z.number() });

const bytesOf = (...values: number[]) =>
  new Uint8Array(Buffer.concat(values.map((n) => BSON.serialize({ n }))));
const batch = (...values: number[]): DataBatch => ({
  documents: values.length,
  bytes: bytesOf(...values),
});

const turn = () => new Promise((resolve) => setImmediate(resolve));
async function turns(count = 5) {
  for (let n = 0; n < count; n++) await turn();
}

/** A child main can drive by hand: what a broken or hostile host could send. */
class FakeChild implements DataChild {
  readonly sent: DataHostRequest[] = [];
  killed = false;
  private listener: (message: unknown) => void = () => undefined;
  private exitListener: (code: number) => void = () => undefined;

  postMessage(message: DataHostRequest) {
    this.sent.push(message);
  }
  onMessage(listener: (message: unknown) => void) {
    this.listener = listener;
  }
  onExit(listener: (code: number) => void) {
    this.exitListener = listener;
  }
  kill() {
    this.killed = true;
  }
  say(message: unknown) {
    this.listener(message);
  }
  exit(code: number) {
    this.exitListener(code);
  }
}

async function started(options: Partial<Parameters<typeof DataHostProcess.start>[0]> = {}) {
  const child = new FakeChild();
  const logger = makeLogger();
  const starting = DataHostProcess.start({ fork: () => child, logger, ...options });
  child.say({ type: 'ready' });
  return { child, host: await starting, logger };
}

/** A real host and a real process, joined by ports that act like the real ones. */
async function joined(tasks: Record<string, DataTask>, options = {}) {
  let toHost: (message: unknown) => void = () => undefined;
  let toMain: (message: unknown) => void = () => undefined;
  let exit: (code: number) => void = () => undefined;
  const fatal = vi.fn();
  const log: DataHostRequest[] = [];
  const child: DataChild = {
    postMessage: (message) => {
      log.push(message);
      setImmediate(() => {
        toHost(structuredClone(message));
      });
    },
    onMessage: (listener) => {
      toMain = listener;
    },
    onExit: (listener) => {
      exit = listener;
    },
    kill: () => undefined,
  };
  const starting = DataHostProcess.start({ fork: () => child, logger: makeLogger(), ...options });
  runDataHost({
    port: {
      postMessage: (message: DataHostMessage) => {
        setImmediate(() => {
          toMain(structuredClone(message));
        });
      },
      onMessage: (listener) => {
        toHost = listener;
      },
    },
    tasks,
    onFatal: fatal,
    aliveIntervalMs: 1_000_000,
  });
  return { host: await starting, fatal, log, exit: (code: number) => exit(code) };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('DataHostProcess, against a host that misbehaves', () => {
  const running = async (handlers = {}) => {
    const context = await started();
    const outcome = context.host.run('task', {}, SummarySchema, handlers);
    return { ...context, outcome };
  };
  const onBatch = () => Promise.resolve();

  it('fails to start when the host never says it is ready', async () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    const starting = DataHostProcess.start({
      fork: () => child,
      logger: makeLogger(),
      readyTimeoutMs: 100,
    });
    const expectation = expect(starting).rejects.toBeInstanceOf(DataHostError);
    await vi.advanceTimersByTimeAsync(100);
    await expectation;
    expect(child.killed).toBe(true);
  });

  it('fails to start when the host exits, or says something else first', async () => {
    const child = new FakeChild();
    const starting = DataHostProcess.start({ fork: () => child, logger: makeLogger() });
    child.exit(1);
    await expect(starting).rejects.toBeInstanceOf(DataHostError);

    const other = new FakeChild();
    const wrong = DataHostProcess.start({ fork: () => other, logger: makeLogger() });
    other.say({ type: 'alive' });
    await expect(wrong).rejects.toBeInstanceOf(DataHostError);
    expect(other.killed).toBe(true);
  });

  it('runs a task and ends the host with its summary', async () => {
    const { child, outcome } = await running();
    expect(child.sent[0]).toEqual({ type: 'start', task: 'task', input: {} });
    child.say({ type: 'done', summary: { count: 3 } });
    expect(await outcome).toEqual({ kind: 'done', summary: { count: 3 } });
    expect(child.killed).toBe(true);
  });

  it('passes on a failure with its position', async () => {
    const { child, outcome } = await running();
    child.say({ type: 'failed', code: 'bad-length', position: { document: 4, offset: 10 } });
    expect(await outcome).toEqual({
      kind: 'failed',
      code: 'bad-length',
      position: { document: 4, offset: 10 },
    });
  });

  const protocolBreaks: [string, unknown][] = [
    ['not an object', 'text'],
    ['an unknown type', { type: 'surprise' }],
    ['an extra field', { type: 'alive', extra: 1 }],
    ['a second ready', { type: 'ready' }],
    ['text in place of a code', { type: 'failed', code: 'quote from a file: secret' }],
    ['a summary of the wrong shape', { type: 'done', summary: { count: 'many' } }],
    ['a summary with more than it should have', { type: 'done', summary: { count: 1, text: 'x' } }],
    [
      'text in a position',
      { type: 'failed', code: 'x', position: { document: 1, line: 'secret' } },
    ],
    ['too much credit', { type: 'credit', count: DATA_CREDIT_WINDOW + 1 }],
  ];
  for (const [name, message] of protocolBreaks) {
    it(`ends the job at ${name}`, async () => {
      const { child, outcome } = await running();
      child.say(message);
      expect(await outcome).toEqual({ kind: 'ended', reason: 'protocolError' });
      expect(child.killed).toBe(true);
    });
  }

  it('ends the job when credit adds up to more than the window', async () => {
    const { child, outcome } = await running();
    child.say({ type: 'credit', count: DATA_CREDIT_WINDOW });
    child.say({ type: 'credit', count: 1 });
    expect(await outcome).toEqual({ kind: 'ended', reason: 'protocolError' });
  });

  it('logs nothing the host sent', async () => {
    const { child, outcome, logger } = await running();
    child.say({ type: 'failed', code: 'quote from a file: secret' });
    await outcome;
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('secret');
  });

  const message = (seq: number, value: DataBatch) => ({ type: 'batch', seq, ...value });

  it('takes batches in order, one at a time, giving credit as each is written', async () => {
    const seen: number[] = [];
    let release: () => void = () => undefined;
    const { child, outcome } = await running({
      onBatch: async ({ documents }: DataBatch) => {
        seen.push(documents);
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    });
    expect(child.sent[1]).toEqual({ type: 'credit', count: DATA_CREDIT_WINDOW });

    child.say(message(0, batch(1)));
    child.say(message(1, batch(1, 2)));
    await turns();
    expect(seen).toEqual([1]);
    expect(child.sent.filter(({ type }) => type === 'credit')).toHaveLength(1);

    release();
    await turns();
    expect(seen).toEqual([1, 2]);
    expect(child.sent.at(-1)).toEqual({ type: 'credit', count: 1 });
    release();
    await turns();

    child.say({ type: 'done', summary: { count: 2 } });
    expect((await outcome).kind).toBe('done');
  });

  it('ends the job at a batch sent past the window', async () => {
    const { child, outcome } = await running({ onBatch: () => new Promise(() => undefined) });
    for (let seq = 0; seq <= DATA_CREDIT_WINDOW; seq++) child.say(message(seq, batch(seq)));
    await turns();
    expect(child.killed).toBe(true);
    void outcome;
  });

  const batchBreaks: [string, (ok: DataBatch) => unknown][] = [
    ['a batch out of order', (ok) => message(1, ok)],
    ['more documents than it holds', (ok) => ({ ...message(0, ok), documents: 2 })],
    ['fewer documents than it holds', () => ({ ...message(0, batch(1, 2)), documents: 1 })],
    ['a cut document', (ok) => ({ ...message(0, ok), bytes: ok.bytes.subarray(0, 5) })],
    ['a batch with no documents', (ok) => ({ ...message(0, ok), documents: 0 })],
    ['a batch of too many documents', (ok) => ({ ...message(0, ok), documents: 1001 })],
    ['a batch that is not bytes', (ok) => ({ ...message(0, ok), bytes: 'text' })],
    [
      'a batch too large, of well-formed documents',
      () => {
        const size = 9 * 1024 * 1024;
        const bytes = new Uint8Array(size * 2);
        const view = new DataView(bytes.buffer);
        view.setInt32(0, size, true);
        view.setInt32(size, size, true);
        return { type: 'batch', seq: 0, documents: 2, bytes };
      },
    ],
  ];
  for (const [name, broken] of batchBreaks) {
    it(`ends the job at ${name}`, async () => {
      const written = vi.fn(onBatch);
      const { child, outcome } = await running({ onBatch: written });
      child.say(broken(batch(1)));
      expect(await outcome).toEqual({ kind: 'ended', reason: 'protocolError' });
      expect(written).not.toHaveBeenCalled();
    });
  }

  it('ends the job at a batch nobody asked for', async () => {
    const { child, outcome } = await running();
    child.say(message(0, batch(1)));
    expect(await outcome).toEqual({ kind: 'ended', reason: 'protocolError' });
  });

  it('ends the job at a batch after the host said there were no more', async () => {
    const { child, outcome } = await running({ onBatch });
    child.say({ type: 'endBatches' });
    child.say(message(0, batch(1)));
    expect(await outcome).toEqual({ kind: 'ended', reason: 'protocolError' });
  });

  it('writes every batch it was given before it reports done', async () => {
    const written: number[] = [];
    const { child, outcome } = await running({
      onBatch: async ({ documents }: DataBatch) => {
        await turn();
        written.push(documents);
      },
    });
    child.say(message(0, batch(1)));
    child.say(message(1, batch(1, 2)));
    child.say({ type: 'done', summary: { count: 3 } });
    await outcome;
    expect(written).toEqual([1, 2]);
  });

  it('writes batches read before a fault, and then reports the fault', async () => {
    const written: number[] = [];
    const { child, outcome } = await running({
      onBatch: async ({ documents }: DataBatch) => {
        await turn();
        written.push(documents);
      },
    });
    child.say(message(0, batch(1)));
    child.say({ type: 'failed', code: 'bad-length' });
    expect((await outcome).kind).toBe('failed');
    expect(written).toEqual([1]);
  });

  it('rejects with the error of a batch it could not write, and ends the host', async () => {
    const { child, outcome } = await running({
      onBatch: () => Promise.reject(new Error('server said no')),
    });
    child.say(message(0, batch(1)));
    await expect(outcome).rejects.toThrow('server said no');
    expect(child.killed).toBe(true);
  });

  it('reports a crash only after the batch being written', async () => {
    let release: () => void = () => undefined;
    const { child, outcome } = await running({
      onBatch: () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    });
    let reported = false;
    void outcome.then(() => {
      reported = true;
    });
    child.say(message(0, batch(1)));
    await turns();
    child.exit(5);
    await turns();
    expect(reported).toBe(false);
    release();
    expect(await outcome).toEqual({ kind: 'ended', reason: 'crashed' });
  });

  it('gives no more credit once the host has crashed', async () => {
    let release: () => void = () => undefined;
    const { child, outcome } = await running({
      onBatch: () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    });
    child.say(message(0, batch(1)));
    await turns();
    child.exit(5);
    const sent = child.sent.length;
    release();
    await outcome;
    expect(child.sent.length).toBe(sent);
  });

  it('kills a host that goes silent', async () => {
    vi.useFakeTimers();
    const { child, host } = await started({ tickMs: 100, silentTicks: 3 });
    const outcome = host.run('task', {}, SummarySchema);
    await vi.advanceTimersByTimeAsync(200);
    child.say({ type: 'alive' });
    await vi.advanceTimersByTimeAsync(200);
    expect(child.killed).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(child.killed).toBe(true);
    expect(await outcome).toEqual({ kind: 'ended', reason: 'stalled' });
  });

  it('asks a host to stop, and takes its answer', async () => {
    const { child, host, outcome } = await running();
    host.cancel();
    expect(child.sent.at(-1)).toEqual({ type: 'cancel' });
    child.say({ type: 'failed', code: 'cancelled' });
    expect(await outcome).toEqual({ kind: 'failed', code: 'cancelled' });
  });

  it('kills a host that does not stop in time', async () => {
    vi.useFakeTimers();
    const { child, host } = await started({ cancelGraceMs: 100 });
    const outcome = host.run('task', {}, SummarySchema);
    host.cancel();
    await vi.advanceTimersByTimeAsync(99);
    expect(child.killed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(child.killed).toBe(true);
    expect(await outcome).toEqual({ kind: 'ended', reason: 'cancelled' });
  });

  it('writes no more batches once cancelled', async () => {
    const written = vi.fn(onBatch);
    const { child, host } = await running({ onBatch: written });
    host.cancel();
    child.say(message(0, batch(1)));
    await turns();
    expect(written).not.toHaveBeenCalled();
  });

  it('runs one task, once', async () => {
    const { host } = await running();
    await expect(host.run('again', {}, SummarySchema)).rejects.toBeInstanceOf(DataHostError);
  });

  it('holds a sender back until the host gives credit', async () => {
    const { child, host } = await running();
    let sent = false;
    const sending = host.send(batch(1)).then(() => {
      sent = true;
    });
    await turns();
    expect(sent).toBe(false);
    child.say({ type: 'credit', count: 1 });
    await sending;
    expect(child.sent.at(-1)).toMatchObject({ type: 'batch', seq: 0, documents: 1 });
  });

  it('rejects a waiting sender when the host ends', async () => {
    const { child, host, outcome } = await running();
    const sending = host.send(batch(1));
    child.exit(1);
    await expect(sending).rejects.toBeInstanceOf(DataHostError);
    await outcome;
  });
});

describe('a host and main together', () => {
  const task = (run: DataTask['run']): DataTask => ({ input: z.unknown(), run });

  it('moves batches from the host to main, never past the window', async () => {
    const TOTAL = 40;
    let sentByHost = 0;
    let written = 0;
    let furthestAhead = 0;
    const { host } = await joined({
      read: task(async (_, context: TaskContext) => {
        for (let n = 0; n < TOTAL; n++) {
          await context.send(batch(n));
          sentByHost += 1;
          furthestAhead = Math.max(furthestAhead, sentByHost - written);
        }
        context.endBatches();
        return { count: TOTAL };
      }),
    });
    const outcome = await host.run('read', {}, SummarySchema, {
      onBatch: async () => {
        await turn();
        await turn();
        written += 1;
      },
    });
    expect(outcome).toEqual({ kind: 'done', summary: { count: TOTAL } });
    expect(written).toBe(TOTAL);
    expect(furthestAhead).toBeLessThanOrEqual(DATA_CREDIT_WINDOW + 1);
  });

  it('moves batches from main to the host, never past the window', async () => {
    const TOTAL = 40;
    let received = 0;
    let sentByMain = 0;
    let furthestAhead = 0;
    const { host } = await joined({
      write: task(async (_, context: TaskContext) => {
        for await (const { documents } of context.batches()) {
          await turn();
          await turn();
          received += documents;
        }
        return { count: received };
      }),
    });
    const outcome = host.run('write', {}, SummarySchema);
    for (let n = 0; n < TOTAL; n++) {
      await host.send(batch(n));
      sentByMain += 1;
      furthestAhead = Math.max(furthestAhead, sentByMain - received);
    }
    host.endBatches();
    expect(await outcome).toEqual({ kind: 'done', summary: { count: TOTAL } });
    expect(furthestAhead).toBeLessThanOrEqual(DATA_CREDIT_WINDOW + 1);
  });

  it('stops a task that is reading, when main cancels', async () => {
    const { host } = await joined({
      read: task(async (_, context: TaskContext) => {
        for (let n = 0; ; n++) await context.send(batch(n));
      }),
    });
    const outcome = host.run('read', {}, SummarySchema, {
      onBatch: async () => {
        await turn();
        host.cancel();
      },
    });
    expect(await outcome).toEqual({ kind: 'failed', code: 'cancelled' });
  });

  it('stops a task waiting for batches, when main cancels', async () => {
    const { host } = await joined({
      write: task(async (_, context: TaskContext) => {
        for await (const item of context.batches()) void item;
        return { count: 0 };
      }),
    });
    const outcome = host.run('write', {}, SummarySchema);
    await turns();
    host.cancel();
    expect(await outcome).toEqual({ kind: 'failed', code: 'cancelled' });
  });

  it('reports a task’s fault by code and position', async () => {
    const { host } = await joined({
      fails: task(() => Promise.reject(new TaskFailure('tooBig', { document: 2 }))),
      file: task(() =>
        Promise.reject(new FileFormatError('truncated', { document: 3, offset: 9 })),
      ),
    });
    expect(await host.run('fails', {}, SummarySchema)).toEqual({
      kind: 'failed',
      code: 'tooBig',
      position: { document: 2 },
    });
    const other = await joined({
      file: task(() =>
        Promise.reject(new FileFormatError('truncated', { document: 3, offset: 9 })),
      ),
    });
    expect(await other.host.run('file', {}, SummarySchema)).toEqual({
      kind: 'failed',
      code: 'truncated',
      position: { document: 3, offset: 9 },
    });
  });

  it('keeps the text of any other error inside the host', async () => {
    const { host } = await joined({
      leaks: task(() => Promise.reject(new Error('secret from a file'))),
    });
    expect(await host.run('leaks', {}, SummarySchema)).toEqual({
      kind: 'failed',
      code: 'internal',
    });
  });

  it('passes progress on, a few times a second', async () => {
    let now = 0;
    const seen: number[] = [];
    let toHost: (message: unknown) => void = () => undefined;
    const port = {
      postMessage: vi.fn((message: DataHostMessage) => {
        if (message.type === 'progress') seen.push(message.progress.documents);
      }),
      onMessage: (listener: (message: unknown) => void) => {
        toHost = listener;
      },
    };
    runDataHost({
      port,
      tasks: {
        go: task((_, context: TaskContext) => {
          now = 250;
          context.progress({ documents: 1, bytes: 1 });
          context.progress({ documents: 2, bytes: 2 });
          now = 500;
          context.progress({ documents: 3, bytes: 3 });
          return Promise.resolve({ count: 0 });
        }),
      },
      onFatal: () => undefined,
      aliveIntervalMs: 1_000_000,
      now: () => now,
    });
    toHost({ type: 'start', task: 'go', input: {} });
    await turns();
    expect(seen).toEqual([1, 3]);
  });

  it('gives credit back only when the task comes for the next batch', async () => {
    const credits: number[] = [];
    let toHost: (message: unknown) => void = () => undefined;
    let release: () => void = () => undefined;
    runDataHost({
      port: {
        postMessage: (message: DataHostMessage) => {
          if (message.type === 'credit') credits.push(message.count);
        },
        onMessage: (listener) => {
          toHost = listener;
        },
      },
      tasks: {
        slow: task(async (_, context: TaskContext) => {
          for await (const item of context.batches()) {
            void item;
            await new Promise<void>((resolve) => {
              release = resolve;
            });
          }
          return { count: 0 };
        }),
      },
      onFatal: () => undefined,
      aliveIntervalMs: 1_000_000,
    });
    toHost({ type: 'start', task: 'slow', input: {} });
    toHost({ type: 'batch', seq: 0, ...batch(1) });
    await turns();
    expect(credits).toEqual([DATA_CREDIT_WINDOW]);
    release();
    await turns();
    expect(credits).toEqual([DATA_CREDIT_WINDOW, 1]);
  });

  describe('a host told what main never says', () => {
    const fatalAt = async (messages: unknown[]) => {
      const fatal = vi.fn();
      let toHost: (message: unknown) => void = () => undefined;
      runDataHost({
        port: {
          postMessage: () => undefined,
          onMessage: (listener) => {
            toHost = listener;
          },
        },
        tasks: {
          wants: {
            input: z.strictObject({ a: z.number() }),
            run: () => new Promise(() => undefined),
          },
        },
        onFatal: fatal,
        aliveIntervalMs: 1_000_000,
      });
      for (const message of messages) toHost(message);
      await turns();
      return fatal;
    };
    const start = { type: 'start', task: 'wants', input: { a: 1 } };
    const message = (seq: number) => ({ type: 'batch', seq, ...batch(1) });

    it('ends at a message it cannot read', async () => {
      expect(await fatalAt(['text'])).toHaveBeenCalled();
    });

    it('ends at a task it does not have, even one named after Object', async () => {
      expect(await fatalAt([{ ...start, task: 'other' }])).toHaveBeenCalled();
      expect(await fatalAt([{ ...start, task: 'constructor' }])).toHaveBeenCalled();
    });

    it('ends at input of the wrong shape', async () => {
      expect(await fatalAt([{ ...start, input: { a: 'x' } }])).toHaveBeenCalled();
    });

    it('ends at a second start', async () => {
      expect(await fatalAt([start, start])).toHaveBeenCalled();
    });

    it('ends at a batch out of order, or past the window', async () => {
      expect(await fatalAt([start, message(1)])).toHaveBeenCalled();
      const flood = Array.from({ length: DATA_CREDIT_WINDOW + 1 }, (_, seq) => message(seq));
      expect(await fatalAt([start, ...flood])).toHaveBeenCalled();
    });

    it('goes on at what fits', async () => {
      expect(await fatalAt([start, message(0)])).not.toHaveBeenCalled();
    });
  });
});
