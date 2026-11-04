// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SHELL_MAX_OPEN,
  type ShellHostRequest,
  type ShellOutput,
  type ShellStatusEvent,
} from '@burrowly/shared';
import type { MongoClient } from 'mongodb';
import type { Logger } from '../logger';
import { ShellProcess, type ShellChild } from './shell-process';
import { PasswordGate } from './password-gate';
import { ShellService } from './shell-service';

const connectionId = '11111111-1111-4111-8111-111111111111';
const evaluationId = '0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a';
const ref = { connectionId, database: 'app' };

/** A host that says it is ready as soon as main listens. */
class FakeChild implements ShellChild {
  readonly sent: ShellHostRequest[] = [];
  killed = false;
  private messageListener: (message: unknown) => void = () => undefined;
  private exitListener: (code: number) => void = () => undefined;

  postMessage(message: ShellHostRequest): void {
    this.sent.push(message);
  }
  onMessage(listener: (message: unknown) => void): void {
    this.messageListener = listener;
    queueMicrotask(() => listener({ type: 'ready' }));
  }
  onExit(listener: (code: number) => void): void {
    this.exitListener = listener;
  }
  kill(): void {
    this.killed = true;
  }
  send(message: unknown): void {
    this.messageListener(message);
  }
  exit(code: number): void {
    this.exitListener(code);
  }
}

function makeLogger(): Logger & { events: string[] } {
  const events: string[] = [];
  const log = (event: string, meta?: Record<string, unknown>): void => {
    events.push(meta ? `${event} ${JSON.stringify(meta)}` : event);
  };
  return { events, debug: log, info: log, warn: log, error: log };
}

function setUp(
  options: {
    connected?: () => boolean;
    record?: () => Promise<void>;
    readOnly?: boolean;
    ask?: (connectionId: string, signal: AbortSignal) => Promise<string | undefined>;
    client?: MongoClient;
    kill?: () => Promise<void>;
  } = {},
) {
  const children: FakeChild[] = [];
  const outputs: ShellOutput[] = [];
  const statuses: ShellStatusEvent[] = [];
  const recorded: Array<[unknown, string]> = [];
  const logger = makeLogger();
  const killOperations = vi.fn(
    (_connectionId: string, _comment: string) => options.kill?.() ?? Promise.resolve(),
  );
  let id = 0;
  const service = new ShellService({
    passwordGate: new PasswordGate(),
    readOnly: () => Promise.resolve(options.readOnly ?? false),
    client: () =>
      (options.connected ?? (() => true))() ? (options.client ?? ({} as MongoClient)) : undefined,
    startProcess: ({ onEnded }) =>
      ShellProcess.start({
        fork: () => {
          const child = new FakeChild();
          children.push(child);
          return child;
        },
        logger,
        ...(onEnded && { onEnded }),
      }),
    history: {
      forget: () => Promise.resolve(),
      record: (shellRef, code) => {
        recorded.push([shellRef, code]);
        return options.record?.() ?? Promise.resolve();
      },
    },
    writes: { killOperations } as never,
    watches: {} as never,
    sendConfirm: () => undefined,
    askPassword: options.ask ?? (() => Promise.resolve(undefined)),
    sendOutput: (output) => outputs.push(output),
    sendStatus: (status) => statuses.push(status),
    logger,
    timeLimitMs: 60_000,
    newId: () => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}`,
  });
  const child = (index = children.length - 1): FakeChild => {
    const found = children[index];
    if (!found) throw new Error('No host was started.');
    return found;
  };
  const answer = (outcome: unknown, index?: number) =>
    child(index).send({ type: 'result', evaluationId, outcome });
  return {
    service,
    children,
    child,
    answer,
    outputs,
    statuses,
    recorded,
    logger,
    killOperations,
  };
}

describe('ShellService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('opens a shell only on a connected connection', async () => {
    const { service, children } = setUp({ connected: () => false });
    await expect(service.open(ref)).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    expect(children).toEqual([]);
  });

  it('opens at most SHELL_MAX_OPEN shells', async () => {
    const { service } = setUp();
    for (let index = 0; index < SHELL_MAX_OPEN; index += 1) await service.open(ref);
    await expect(service.open(ref)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('runs an input, sending its output in batches before its result', async () => {
    const { service, child, outputs, statuses, recorded } = setUp();
    const { shellId } = await service.open(ref);
    const running = service.evaluate({ shellId, evaluationId, code: 'print(1); 2' });
    expect(child().sent).toEqual([
      { type: 'evaluate', evaluationId, code: 'print(1); 2', timeLimitMs: 60_000, database: 'app' },
    ]);
    child().send({ type: 'print', evaluationId, lines: ['1'], dropped: 0 });
    child().send({ type: 'print', evaluationId, lines: ['one more'], dropped: 0 });
    expect(outputs).toEqual([]);
    const display = { type: 'data', shape: 'value', ejson: '{"$numberInt":"2"}' };
    child().send({ type: 'result', evaluationId, outcome: { kind: 'value', display } });
    expect(await running).toEqual({ outcome: { kind: 'value', display } });
    expect(outputs).toEqual([{ shellId, evaluationId, lines: ['1', 'one more'], dropped: 0 }]);
    expect(statuses).toEqual([
      { shellId, status: 'running', database: 'app' },
      { shellId, status: 'idle', database: 'app' },
    ]);
    expect(recorded).toEqual([[ref, 'print(1); 2']]);
  });

  it('sends output while an input runs, at most every 250 ms', async () => {
    const { service, child, answer, outputs } = setUp();
    const { shellId } = await service.open(ref);
    const running = service.evaluate({ shellId, evaluationId, code: 'loop()' });
    child().send({ type: 'print', evaluationId, lines: ['a'], dropped: 0 });
    await vi.advanceTimersByTimeAsync(250);
    expect(outputs).toHaveLength(1);
    answer({ kind: 'none' });
    await running;
  });

  it('runs one input at a time, and refuses an unknown shell', async () => {
    const { service, answer } = setUp();
    const { shellId } = await service.open(ref);
    const running = service.evaluate({ shellId, evaluationId, code: '1' });
    await expect(service.evaluate({ shellId, evaluationId, code: '2' })).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    answer({ kind: 'none' });
    await running;
    await expect(
      service.evaluate({ shellId: evaluationId, evaluationId, code: '1' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('runs an input even when its history cannot be written', async () => {
    const { service, answer, logger } = setUp({
      record: () => Promise.reject(Object.assign(new Error('full'), { code: 'ENOSPC' })),
    });
    const { shellId } = await service.open(ref);
    const running = service.evaluate({ shellId, evaluationId, code: '1' });
    answer({ kind: 'none' });
    expect(await running).toEqual({ outcome: { kind: 'none' } });
    expect(logger.events).toContain('shell.history_not_recorded {"code":"ENOSPC"}');
  });

  it('forwards Stop to the running input only, and kills its server operations', async () => {
    const { service, child, answer, killOperations } = setUp();
    const { shellId } = await service.open(ref);
    expect(service.stop(shellId)).toEqual({ stopped: false });
    expect(killOperations).not.toHaveBeenCalled();
    const running = service.evaluate({ shellId, evaluationId, code: 'while (true) {}' });
    expect(service.stop(shellId)).toEqual({ stopped: true });
    expect(child().sent.at(-1)).toEqual({ type: 'stop', evaluationId });
    // At once, and again as the input ends, for an operation that reached the server late.
    expect(killOperations).toHaveBeenCalledWith(connectionId, `burrowly-shell:${evaluationId}`);
    answer({ kind: 'stopped', reason: 'stop', restarted: false });
    expect(await running).toEqual({
      outcome: { kind: 'stopped', reason: 'stop', restarted: false },
    });
    expect(killOperations).toHaveBeenCalledTimes(2);
  });

  it('kills the server operations of an input that ended early, and of no other', async () => {
    const { service, child, answer, killOperations } = setUp();
    const { shellId } = await service.open(ref);
    const finished = service.evaluate({ shellId, evaluationId, code: '1' });
    answer({ kind: 'error', error: { name: 'Error', message: 'x' } });
    await finished;
    expect(killOperations).not.toHaveBeenCalled();
    for (const reason of ['timeLimit', 'memory'] as const) {
      const running = service.evaluate({ shellId, evaluationId, code: 'x' });
      answer({ kind: 'stopped', reason, restarted: false });
      await running;
    }
    expect(killOperations).toHaveBeenCalledTimes(2);
    const crashed = service.evaluate({ shellId, evaluationId, code: 'x' });
    child().exit(1);
    expect(await crashed).toEqual({ outcome: { kind: 'hostEnded', reason: 'crashed' } });
    expect(killOperations).toHaveBeenCalledTimes(3);
  });

  it('kills a stopped input’s operations when its host ignores Stop, after the grace period', async () => {
    const { service, child, killOperations } = setUp();
    const { shellId } = await service.open(ref);
    const running = service.evaluate({ shellId, evaluationId, code: 'while (true) {}' });
    service.stop(shellId);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await running).toEqual({ outcome: { kind: 'hostEnded', reason: 'killedAfterStop' } });
    expect(child().killed).toBe(true);
    expect(killOperations).toHaveBeenCalledTimes(2);
  });

  it('ends what an input waits for in main at the time limit', async () => {
    const hanging = {
      db: () => ({
        admin: () => ({ listDatabases: () => new Promise(() => undefined) }),
      }),
    } as unknown as MongoClient;
    const { service, child, answer, killOperations } = setUp({ client: hanging });
    const { shellId } = await service.open(ref);
    const running = service.evaluate({ shellId, evaluationId, code: 'show dbs' });
    child().send({ type: 'call', evaluationId, callId: 0, operation: { op: 'listDatabases' } });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(child().sent.at(-1)).toMatchObject({ type: 'evaluate' });
    await vi.advanceTimersByTimeAsync(250);
    await vi.waitFor(() =>
      expect(child().sent.at(-1)).toMatchObject({ type: 'reply', reply: { ok: false } }),
    );
    expect(killOperations).toHaveBeenCalledWith(connectionId, `burrowly-shell:${evaluationId}`);
    answer({ kind: 'stopped', reason: 'timeLimit', restarted: false });
    await running;
  });

  it('logs only a code when its server operations cannot be killed', async () => {
    const { service, answer, logger } = setUp({
      kill: () => Promise.reject(Object.assign(new Error('secretReason'), { code: 13 })),
    });
    const { shellId } = await service.open(ref);
    const running = service.evaluate({ shellId, evaluationId, code: 'secretInput()' });
    service.stop(shellId);
    answer({ kind: 'stopped', reason: 'stop', restarted: false });
    await running;
    await vi.waitFor(() => expect(logger.events).toContain('shell.kill_failed {"code":13}'));
    expect(logger.events.join('\n')).not.toMatch(/secret/);
  });

  it('marks a shell whose process crashed, and restarts it', async () => {
    const { service, child, children, answer, statuses } = setUp();
    const { shellId } = await service.open(ref);
    child().exit(1);
    expect(statuses.at(-1)).toEqual({ shellId, status: 'crashed', database: 'app' });
    await expect(service.evaluate({ shellId, evaluationId, code: '1' })).rejects.toMatchObject({
      code: 'UNAVAILABLE',
    });
    expect(await service.restart(shellId)).toEqual({ shellId });
    expect(children).toHaveLength(2);
    expect(statuses.at(-1)).toEqual({ shellId, status: 'idle', database: 'app' });
    const running = service.evaluate({ shellId, evaluationId, code: '1' });
    answer({ kind: 'none' });
    expect(await running).toEqual({ outcome: { kind: 'none' } });
  });

  it('ends a running input when restarted, without marking the new process', async () => {
    const { service, children, statuses } = setUp();
    const { shellId } = await service.open(ref);
    const running = service.evaluate({ shellId, evaluationId, code: 'while (true) {}' });
    await service.restart(shellId);
    expect(await running).toEqual({ outcome: { kind: 'hostEnded', reason: 'closed' } });
    expect(children[0]?.killed).toBe(true);
    expect(statuses.at(-1)).toEqual({ shellId, status: 'idle', database: 'app' });
  });

  it('ends the shells of a connection that closed; Restart needs it connected again', async () => {
    let connected = true;
    const { service, child, statuses } = setUp({ connected: () => connected });
    const { shellId } = await service.open(ref);
    connected = false;
    service.connectionClosed(connectionId);
    expect(child().killed).toBe(true);
    expect(statuses.at(-1)).toEqual({ shellId, status: 'closed', database: 'app' });
    await expect(service.restart(shellId)).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    connected = true;
    await service.restart(shellId);
    expect(statuses.at(-1)).toEqual({ shellId, status: 'idle', database: 'app' });
  });

  it('closes one shell, or all of them', async () => {
    const { service, children } = setUp();
    const { shellId } = await service.open(ref);
    await service.open(ref);
    expect(service.close(shellId)).toEqual({ closed: true });
    expect(service.close(shellId)).toEqual({ closed: false });
    expect(children.map((child) => child.killed)).toEqual([true, false]);
    service.closeAll();
    expect(children.map((child) => child.killed)).toEqual([true, true]);
    await expect(service.restart(shellId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('lists a database’s collections for completion, and nothing when it cannot', async () => {
    const listing = {
      db: (name: string) => ({
        listCollections: () => ({
          toArray: () =>
            name === 'broken'
              ? Promise.reject(Object.assign(new Error('secret'), { code: 13 }))
              : Promise.resolve([{ name: 'b' }, { name: 'a' }]),
        }),
      }),
    } as unknown as MongoClient;
    const { service, logger } = setUp({ client: listing });
    const { shellId } = await service.open(ref);
    expect(await service.complete({ shellId, database: 'app' })).toEqual({
      collections: ['a', 'b'],
    });
    expect(await service.complete({ shellId, database: 'broken' })).toEqual({ collections: [] });
    expect(logger.events).toContain('shell.complete_failed {"code":13}');
    await expect(
      service.complete({ shellId: evaluationId, database: 'app' }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('asks the shell for its globals, and has none for an ended shell', async () => {
    const { service, child } = setUp();
    const { shellId } = await service.open(ref);
    const asked = service.globals({ shellId, code: 'x' });
    expect(child().sent.at(-1)).toEqual({ type: 'inspect', requestId: 0, code: 'x' });
    child().send({ type: 'inspected', requestId: 0, names: ['x'] });
    expect(await asked).toEqual({ names: ['x'] });
    child().exit(1);
    expect(await service.globals({ shellId })).toEqual({ names: [] });
  });

  it('never logs input or output', async () => {
    const { service, child, answer, logger } = setUp();
    const { shellId } = await service.open(ref);
    const running = service.evaluate({ shellId, evaluationId, code: 'secretInput()' });
    child().send({ type: 'print', evaluationId, lines: ['secretOutput'], dropped: 0 });
    answer({ kind: 'error', error: { name: 'Error', message: 'secretMessage' } });
    await running;
    service.closeAll();
    expect(logger.events.join('\n')).not.toMatch(/secret/);
  });

  it('answers the input’s database calls: `use` changes the shell’s database', async () => {
    const { service, child, answer, statuses } = setUp();
    const { shellId } = await service.open(ref);
    const running = service.evaluate({ shellId, evaluationId, code: 'use other' });
    child().send({
      type: 'call',
      evaluationId,
      callId: 0,
      operation: { op: 'use', database: 'other' },
    });
    await vi.waitFor(() => expect(child().sent.at(-1)).toMatchObject({ type: 'reply', callId: 0 }));
    expect(child().sent.at(-1)).toEqual({
      type: 'reply',
      evaluationId,
      callId: 0,
      reply: { ok: true, ejson: 'null' },
    });
    expect(statuses.at(-1)).toEqual({ shellId, status: 'running', database: 'other' });
    answer({ kind: 'none' });
    await running;
    // The next input starts in it, and is kept in its history.
    const next = service.evaluate({ shellId, evaluationId, code: 'db' });
    expect(child().sent.at(-1)).toMatchObject({ type: 'evaluate', database: 'other' });
    answer({ kind: 'none' });
    await next;
  });

  describe('passwordPrompt()', () => {
    const SECRET = 'hunter2-marker';
    const call = { type: 'call', evaluationId, callId: 0, operation: { op: 'passwordPrompt' } };

    /** A prompt no one answers: it waits until its signal ends it. */
    function waitingPrompt() {
      const asked = vi.fn();
      const ended = vi.fn();
      const ask = (_connectionId: string, signal: AbortSignal) =>
        new Promise<undefined>((resolve) => {
          asked();
          signal.addEventListener(
            'abort',
            () => {
              ended();
              resolve(undefined);
            },
            { once: true },
          );
        });
      return { ask, asked, ended };
    }

    it('gives the shell an id, and the password goes nowhere else', async () => {
      const { service, child, answer, outputs, statuses, logger } = setUp({
        ask: () => Promise.resolve(SECRET),
      });
      const { shellId } = await service.open(ref);
      const running = service.evaluate({ shellId, evaluationId, code: 'passwordPrompt()' });
      child().send(call);
      await vi.waitFor(() =>
        expect(child().sent.at(-1)).toMatchObject({ type: 'reply', reply: { ok: true } }),
      );
      const reply = child().sent.at(-1) as { reply: { ejson: string } };
      expect(JSON.parse(reply.reply.ejson)).toMatch(/^[0-9a-f-]{36}$/);
      answer({ kind: 'none' });
      const response = await running;
      expect(
        JSON.stringify([child().sent, outputs, statuses, response, logger.events]),
      ).not.toContain(SECRET);
      expect(logger.events).toContain('shell.password_prompt {"answered":true}');
    });

    it('stops the input on Cancel', async () => {
      const { service, child, answer } = setUp({ ask: () => Promise.resolve(undefined) });
      const { shellId } = await service.open(ref);
      const running = service.evaluate({ shellId, evaluationId, code: 'passwordPrompt()' });
      child().send(call);
      await vi.waitFor(() =>
        expect(child().sent.some((message) => message.type === 'stop')).toBe(true),
      );
      await vi.waitFor(() =>
        expect(child().sent.at(-1)).toMatchObject({ type: 'reply', reply: { ok: false } }),
      );
      answer({ kind: 'stopped', reason: 'stop', restarted: false });
      await running;
    });

    it('refuses on a read-only connection, before asking', async () => {
      const { ask, asked } = waitingPrompt();
      const { service, child, answer } = setUp({ readOnly: true, ask });
      const { shellId } = await service.open(ref);
      const running = service.evaluate({ shellId, evaluationId, code: 'passwordPrompt()' });
      child().send(call);
      await vi.waitFor(() =>
        expect(child().sent.at(-1)).toMatchObject({
          type: 'reply',
          reply: { ok: false, error: { message: expect.stringContaining('read-only') as string } },
        }),
      );
      expect(asked).not.toHaveBeenCalled();
      answer({ kind: 'none' });
      await running;
    });

    it.each<[string, (setup: ReturnType<typeof setUp>, shellId: string) => void]>([
      ['Stop', ({ service }, shellId) => void service.stop(shellId)],
      ['closing the tab', ({ service }, shellId) => void service.close(shellId)],
      ['the connection closing', ({ service }) => service.connectionClosed(connectionId)],
      ['the window reloading', ({ service }) => service.closeAll()],
      ['a host that dies', ({ child }) => child().exit(1)],
    ])('ends the wait on %s', async (name, end) => {
      const { ask, asked, ended } = waitingPrompt();
      const setup = setUp({ ask });
      const { shellId } = await setup.service.open(ref);
      const running = setup.service.evaluate({ shellId, evaluationId, code: 'passwordPrompt()' });
      setup.child().send(call);
      await vi.waitFor(() => expect(asked).toHaveBeenCalled());
      end(setup, shellId);
      await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
      if (name === 'Stop') setup.answer({ kind: 'stopped', reason: 'stop', restarted: false });
      await running;
    });

    it('ends the wait at the time limit', async () => {
      const { ask, asked, ended } = waitingPrompt();
      const { service, child, answer } = setUp({ ask });
      const { shellId } = await service.open(ref);
      const running = service.evaluate({ shellId, evaluationId, code: 'passwordPrompt()' });
      child().send(call);
      await vi.waitFor(() => expect(asked).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(50_000);
      expect(ended).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(11_000);
      expect(ended).toHaveBeenCalledOnce();
      answer({ kind: 'stopped', reason: 'timeLimit', restarted: false });
      await running;
    });
  });

  it('refuses a call it does not know, without ending the shell', async () => {
    const { service, child, answer } = setUp();
    const { shellId } = await service.open(ref);
    const running = service.evaluate({ shellId, evaluationId, code: 'x' });
    child().send({ type: 'call', evaluationId, callId: 0, operation: { op: 'dropDatabase' } });
    expect(child().sent.at(-1)).toMatchObject({ type: 'reply', reply: { ok: false } });
    expect(child().killed).toBe(false);
    answer({ kind: 'none' });
    await running;
  });

  it('fails the input’s waiting calls at once on Stop', async () => {
    const hanging = {
      db: () => ({
        admin: () => ({ listDatabases: () => new Promise(() => undefined) }),
      }),
    } as unknown as MongoClient;
    const { service, child, answer } = setUp({ client: hanging });
    const { shellId } = await service.open(ref);
    const running = service.evaluate({ shellId, evaluationId, code: 'show dbs' });
    child().send({ type: 'call', evaluationId, callId: 0, operation: { op: 'listDatabases' } });
    service.stop(shellId);
    await vi.waitFor(() => expect(child().sent.at(-1)).toMatchObject({ type: 'reply' }));
    expect(child().sent.at(-1)).toEqual({
      type: 'reply',
      evaluationId,
      callId: 0,
      reply: { ok: false, error: { name: 'BurrowlyError', message: 'The input was stopped.' } },
    });
    answer({ kind: 'stopped', reason: 'stop', restarted: false });
    await running;
  });
});
