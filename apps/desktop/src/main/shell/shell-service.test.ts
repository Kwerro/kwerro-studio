// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SHELL_MAX_OPEN,
  type ShellHostRequest,
  type ShellOutput,
  type ShellStatusEvent,
} from '@burrowly/shared';
import type { Logger } from '../logger';
import { ShellProcess, type ShellChild } from './shell-process';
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

function setUp(options: { connected?: () => boolean; record?: () => Promise<void> } = {}) {
  const children: FakeChild[] = [];
  const outputs: ShellOutput[] = [];
  const statuses: ShellStatusEvent[] = [];
  const recorded: Array<[unknown, string]> = [];
  const logger = makeLogger();
  let id = 0;
  const service = new ShellService({
    isConnected: options.connected ?? (() => true),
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
      record: (shellRef, code) => {
        recorded.push([shellRef, code]);
        return options.record?.() ?? Promise.resolve();
      },
    },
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
  return { service, children, child, answer, outputs, statuses, recorded, logger };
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
      { type: 'evaluate', evaluationId, code: 'print(1); 2', timeLimitMs: 60_000 },
    ]);
    child().send({ type: 'print', evaluationId, lines: ['1'], dropped: 0 });
    child().send({ type: 'print', evaluationId, lines: ['one more'], dropped: 0 });
    expect(outputs).toEqual([]);
    const display = { type: 'data', shape: 'value', ejson: '{"$numberInt":"2"}' };
    child().send({ type: 'result', evaluationId, outcome: { kind: 'value', display } });
    expect(await running).toEqual({ outcome: { kind: 'value', display } });
    expect(outputs).toEqual([{ shellId, evaluationId, lines: ['1', 'one more'], dropped: 0 }]);
    expect(statuses).toEqual([
      { shellId, status: 'running' },
      { shellId, status: 'idle' },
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

  it('forwards Stop to the running input only', async () => {
    const { service, child, answer } = setUp();
    const { shellId } = await service.open(ref);
    expect(service.stop(shellId)).toEqual({ stopped: false });
    const running = service.evaluate({ shellId, evaluationId, code: 'while (true) {}' });
    expect(service.stop(shellId)).toEqual({ stopped: true });
    expect(child().sent.at(-1)).toEqual({ type: 'stop', evaluationId });
    answer({ kind: 'stopped', reason: 'stop', restarted: false });
    expect(await running).toEqual({
      outcome: { kind: 'stopped', reason: 'stop', restarted: false },
    });
  });

  it('marks a shell whose process crashed, and restarts it', async () => {
    const { service, child, children, answer, statuses } = setUp();
    const { shellId } = await service.open(ref);
    child().exit(1);
    expect(statuses.at(-1)).toEqual({ shellId, status: 'crashed' });
    await expect(service.evaluate({ shellId, evaluationId, code: '1' })).rejects.toMatchObject({
      code: 'UNAVAILABLE',
    });
    expect(await service.restart(shellId)).toEqual({ shellId });
    expect(children).toHaveLength(2);
    expect(statuses.at(-1)).toEqual({ shellId, status: 'idle' });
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
    expect(statuses.at(-1)).toEqual({ shellId, status: 'idle' });
  });

  it('ends the shells of a connection that closed; Restart needs it connected again', async () => {
    let connected = true;
    const { service, child, statuses } = setUp({ connected: () => connected });
    const { shellId } = await service.open(ref);
    connected = false;
    service.connectionClosed(connectionId);
    expect(child().killed).toBe(true);
    expect(statuses.at(-1)).toEqual({ shellId, status: 'closed' });
    await expect(service.restart(shellId)).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    connected = true;
    await service.restart(shellId);
    expect(statuses.at(-1)).toEqual({ shellId, status: 'idle' });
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
});
