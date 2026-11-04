// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShellHostRequest } from '@burrowly/shared';
import type { Logger } from '../logger';
import { ShellProcess, ShellProcessError, type ShellChild } from './shell-process';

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
  lastEvaluationId(): string {
    const last = this.sent.findLast((message) => message.type === 'evaluate');
    if (!last) throw new Error('Nothing was evaluated.');
    return last.evaluationId;
  }
}

function makeLogger(): Logger & { events: string[] } {
  const events: string[] = [];
  const log = (event: string, meta?: Record<string, unknown>): void => {
    events.push(meta ? `${event} ${JSON.stringify(meta)}` : event);
  };
  return { events, debug: log, info: log, warn: log, error: log };
}

describe('ShellProcess', () => {
  let child: FakeChild;
  let logger: ReturnType<typeof makeLogger>;

  beforeEach(() => {
    vi.useFakeTimers();
    child = new FakeChild();
    logger = makeLogger();
  });

  afterEach(() => vi.useRealTimers());

  async function started(): Promise<ShellProcess> {
    const starting = ShellProcess.start({ fork: () => child, logger });
    child.send({ type: 'ready' });
    return starting;
  }

  describe('start', () => {
    it('resolves once the host says it is ready', async () => {
      const shell = await started();
      expect(shell.hasEnded).toBe(false);
      expect(logger.events).toEqual(['shell.host_started']);
    });

    it('fails and kills the host if it is not ready in time', async () => {
      const starting = ShellProcess.start({ fork: () => child, logger, readyTimeoutMs: 1_000 });
      const failure = expect(starting).rejects.toEqual(new ShellProcessError('START_FAILED'));
      await vi.advanceTimersByTimeAsync(1_000);
      await failure;
      expect(child.killed).toBe(true);
    });

    it('fails if the host exits before it is ready', async () => {
      const starting = ShellProcess.start({ fork: () => child, logger });
      const failure = expect(starting).rejects.toEqual(new ShellProcessError('START_FAILED'));
      child.exit(1);
      await failure;
    });

    it('fails and kills the host if its first message is not ready', async () => {
      const starting = ShellProcess.start({ fork: () => child, logger });
      const failure = expect(starting).rejects.toEqual(new ShellProcessError('START_FAILED'));
      child.send({
        type: 'print',
        evaluationId: crypto.randomUUID(),
        lines: ['early'],
        dropped: 0,
      });
      await failure;
      expect(child.killed).toBe(true);
    });
  });

  describe('evaluate', () => {
    it('sends the input and resolves with its outcome, passing printed lines on', async () => {
      const shell = await started();
      const printed: Array<[string[], number]> = [];
      const running = shell.evaluate('print(1); 2', {
        timeLimitMs: 1_000,
        database: 'test',
        onPrint: (lines, dropped) => printed.push([lines, dropped]),
      });
      const evaluationId = child.lastEvaluationId();
      expect(child.sent).toEqual([
        {
          type: 'evaluate',
          evaluationId,
          code: 'print(1); 2',
          timeLimitMs: 1_000,
          database: 'test',
        },
      ]);
      child.send({ type: 'print', evaluationId, lines: ['1', 'one'], dropped: 3 });
      child.send({
        type: 'result',
        evaluationId,
        outcome: { kind: 'value', display: { type: 'text', text: '2' } },
        notice: 'localDeclarations',
      });
      expect(await running).toEqual({
        outcome: { kind: 'value', display: { type: 'text', text: '2' } },
        notice: 'localDeclarations',
      });
      expect(printed).toEqual([[['1', 'one'], 3]]);
      expect(shell.isRunning).toBe(false);
    });

    it('runs one evaluation at a time', async () => {
      const shell = await started();
      void shell.evaluate('1', { timeLimitMs: 1_000, database: 'test', onPrint: () => undefined });
      await expect(
        shell.evaluate('2', { timeLimitMs: 1_000, database: 'test', onPrint: () => undefined }),
      ).rejects.toEqual(new ShellProcessError('BUSY'));
      expect(child.sent).toHaveLength(1);
    });

    it('never logs input, output or errors', async () => {
      const shell = await started();
      const running = shell.evaluate('secretInput()', {
        timeLimitMs: 1_000,
        database: 'test',
        onPrint: () => undefined,
      });
      const evaluationId = child.lastEvaluationId();
      child.send({ type: 'print', evaluationId, lines: ['secret output'], dropped: 0 });
      child.send({
        type: 'result',
        evaluationId,
        outcome: { kind: 'error', error: { name: 'Error', message: 'secret message' } },
      });
      await running;
      expect(logger.events.join('\n')).not.toMatch(/secret/);
    });
  });

  describe('an untrusted host', () => {
    it.each([
      [
        'a message that does not fit the protocol',
        { type: 'print', evaluationId: 'x', lines: [1], dropped: 0 },
      ],
      ['an unknown message type', { type: 'call' }],
      ['a second ready', { type: 'ready' }],
    ])('is killed for %s', async (_, message) => {
      const shell = await started();
      const running = shell.evaluate('1', {
        timeLimitMs: 1_000,
        database: 'test',
        onPrint: () => undefined,
      });
      child.send(message);
      expect(await running).toEqual({ outcome: { kind: 'hostEnded', reason: 'protocolError' } });
      expect(child.killed).toBe(true);
      expect(shell.hasEnded).toBe(true);
      expect(logger.events).toContain('shell.protocol_error');
    });

    it('is killed for a message about another evaluation', async () => {
      const shell = await started();
      const running = shell.evaluate('1', {
        timeLimitMs: 1_000,
        database: 'test',
        onPrint: () => undefined,
      });
      child.send({ type: 'result', evaluationId: crypto.randomUUID(), outcome: { kind: 'none' } });
      expect(await running).toEqual({ outcome: { kind: 'hostEnded', reason: 'protocolError' } });
    });

    it('is killed for a message when nothing is running', async () => {
      const shell = await started();
      child.send({ type: 'print', evaluationId: crypto.randomUUID(), lines: ['x'], dropped: 0 });
      expect(child.killed).toBe(true);
      await expect(
        shell.evaluate('1', { timeLimitMs: 1_000, database: 'test', onPrint: () => undefined }),
      ).rejects.toEqual(new ShellProcessError('ENDED'));
    });

    it.each([
      ['too many printed lines', { lines: Array.from({ length: 10_001 }, () => 'x'), dropped: 0 }],
      [
        'too many printed bytes',
        { lines: Array.from({ length: 9 }, () => 'x'.repeat(1024 * 1024)), dropped: 0 },
      ],
      ['a negative drop count', { lines: [], dropped: -1 }],
    ])('is killed for %s', async (_, batch) => {
      const shell = await started();
      const running = shell.evaluate('1', {
        timeLimitMs: 1_000,
        database: 'test',
        onPrint: () => undefined,
      });
      child.send({ type: 'print', evaluationId: child.lastEvaluationId(), ...batch });
      expect(await running).toEqual({ outcome: { kind: 'hostEnded', reason: 'protocolError' } });
    });

    it('is killed for a result that is not well formed', async () => {
      const shell = await started();
      const running = shell.evaluate('1', {
        timeLimitMs: 1_000,
        database: 'test',
        onPrint: () => undefined,
      });
      child.send({
        type: 'result',
        evaluationId: child.lastEvaluationId(),
        outcome: { kind: 'value', display: { type: 'data', shape: 'table', ejson: '{}' } },
      });
      expect(await running).toEqual({ outcome: { kind: 'hostEnded', reason: 'protocolError' } });
    });

    it('is killed for data whose Extended JSON is not the shape it claims', async () => {
      for (const display of [
        { type: 'data', shape: 'document', ejson: '[1' },
        { type: 'data', shape: 'document', ejson: '[]' },
        { type: 'data', shape: 'documents', ejson: '[{"a":1},2]' },
      ]) {
        child = new FakeChild();
        const shell = await started();
        const running = shell.evaluate('x', {
          timeLimitMs: 1_000,
          database: 'test',
          onPrint: () => undefined,
        });
        child.send({
          type: 'result',
          evaluationId: child.lastEvaluationId(),
          outcome: { kind: 'value', display },
        });
        expect(await running).toEqual({ outcome: { kind: 'hostEnded', reason: 'protocolError' } });
        expect(child.killed).toBe(true);
      }
    });

    it('passes well-formed data on, and uses the evaluation id it is given', async () => {
      const shell = await started();
      const evaluationId = '0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a';
      const running = shell.evaluate('x', {
        evaluationId,
        timeLimitMs: 1_000,
        database: 'test',
        onPrint: () => undefined,
      });
      expect(child.lastEvaluationId()).toBe(evaluationId);
      const display = { type: 'data', shape: 'documents', ejson: '[{"a":{"$numberInt":"1"}}]' };
      child.send({ type: 'result', evaluationId, outcome: { kind: 'value', display } });
      expect(await running).toEqual({ outcome: { kind: 'value', display } });
    });

    it('is killed for an oversized printed line', async () => {
      const shell = await started();
      const running = shell.evaluate('1', {
        timeLimitMs: 1_000,
        database: 'test',
        onPrint: () => undefined,
      });
      child.send({
        type: 'print',
        evaluationId: child.lastEvaluationId(),
        lines: ['x'.repeat(1024 * 1024 + 1)],
        dropped: 0,
      });
      expect(await running).toEqual({ outcome: { kind: 'hostEnded', reason: 'protocolError' } });
    });
  });

  describe('inspect', () => {
    it('asks the host between evaluations, and passes its answer on', async () => {
      const shell = await started();
      const asked = shell.inspect('let a =');
      expect(child.sent.at(-1)).toEqual({ type: 'inspect', requestId: 0, code: 'let a =' });
      const syntaxError = { name: 'SyntaxError', message: 'unexpected end', line: 1, column: 8 };
      child.send({ type: 'inspected', requestId: 0, names: ['a', 'db'], syntaxError });
      expect(await asked).toEqual({ names: ['a', 'db'], syntaxError });
    });

    it('answers with nothing while an input runs, without asking the host', async () => {
      const shell = await started();
      void shell.evaluate('while (true) {}', {
        timeLimitMs: 60_000,
        database: 'app',
        onPrint: () => undefined,
      });
      const sent = child.sent.length;
      expect(await shell.inspect('x')).toEqual({ names: [] });
      expect(child.sent).toHaveLength(sent);
    });

    it('gives up on a slow host, and ignores its late answer', async () => {
      const shell = await started();
      const asked = shell.inspect();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await asked).toEqual({ names: [] });
      child.send({ type: 'inspected', requestId: 0, names: ['late'] });
      expect(child.killed).toBe(false);
    });

    it('ends a host that answers what it was not asked', async () => {
      await started();
      child.send({ type: 'inspected', requestId: 7, names: [] });
      expect(child.killed).toBe(true);
      expect(logger.events).toContain('shell.protocol_error');
    });
  });

  describe('stop and limits', () => {
    it('asks the host to stop the running evaluation', async () => {
      const shell = await started();
      const running = shell.evaluate('while (true) {}', {
        timeLimitMs: 60_000,
        database: 'test',
        onPrint: () => undefined,
      });
      const evaluationId = child.lastEvaluationId();
      shell.stop();
      expect(child.sent.at(-1)).toEqual({ type: 'stop', evaluationId });
      child.send({
        type: 'result',
        evaluationId,
        outcome: { kind: 'stopped', reason: 'stop', restarted: false },
      });
      expect(await running).toEqual({
        outcome: { kind: 'stopped', reason: 'stop', restarted: false },
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(child.killed).toBe(false);
    });

    it('kills the host when it does not stop within the grace period', async () => {
      const shell = await started();
      const running = shell.evaluate('while (true) {}', {
        timeLimitMs: 60_000,
        database: 'test',
        onPrint: () => undefined,
      });
      shell.stop();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await running).toEqual({ outcome: { kind: 'hostEnded', reason: 'killedAfterStop' } });
      expect(child.killed).toBe(true);
      expect(logger.events).toContain('shell.killed_after_stop');
    });

    it('kills the host when an evaluation runs well past its time limit', async () => {
      const shell = await started();
      const running = shell.evaluate('1', {
        timeLimitMs: 1_000,
        database: 'test',
        onPrint: () => undefined,
      });
      await vi.advanceTimersByTimeAsync(5_999);
      expect(child.killed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await running).toEqual({ outcome: { kind: 'hostEnded', reason: 'killedAfterStop' } });
    });

    it('ends a running evaluation when the host crashes', async () => {
      const shell = await started();
      const running = shell.evaluate('1', {
        timeLimitMs: 1_000,
        database: 'test',
        onPrint: () => undefined,
      });
      child.exit(1);
      expect(await running).toEqual({ outcome: { kind: 'hostEnded', reason: 'crashed' } });
      expect(logger.events).toContain('shell.host_exited {"code":1}');
    });

    it('tells once when the host ends, also while idle', async () => {
      const onEnded = vi.fn();
      const starting = ShellProcess.start({ fork: () => child, logger, onEnded });
      child.send({ type: 'ready' });
      const shell = await starting;
      child.exit(1);
      shell.close();
      expect(onEnded).toHaveBeenCalledTimes(1);
      expect(onEnded).toHaveBeenCalledWith('crashed');
    });

    it('ends a running evaluation when closed', async () => {
      const shell = await started();
      const running = shell.evaluate('1', {
        timeLimitMs: 1_000,
        database: 'test',
        onPrint: () => undefined,
      });
      shell.close();
      expect(await running).toEqual({ outcome: { kind: 'hostEnded', reason: 'closed' } });
      expect(child.killed).toBe(true);
    });
  });
});
