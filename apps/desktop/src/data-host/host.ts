// SPDX-License-Identifier: GPL-3.0-or-later

import { CreditGate, FileFormatError } from '@burrowly/core';
import {
  DATA_CREDIT_WINDOW,
  DataHostRequestSchema,
  type DataBatch,
  type DataHostMessage,
  type DataHostRequest,
  type DataPosition,
  type DataProgress,
} from '@burrowly/shared';
import type { z } from 'zod';

/*
 * A data host: a utility process that does the file work of one job, then
 * ends. Faults reach main as codes and positions, never text. An error from
 * a file could hold what the file holds, so nothing but a code passes.
 */

const ALIVE_INTERVAL_MS = 5_000;
const PROGRESS_INTERVAL_MS = 250;

export interface DataHostPort {
  postMessage(message: DataHostMessage): void;
  onMessage(listener: (message: unknown) => void): void;
}

/** What a task sees of the host. */
export interface TaskContext {
  /** Aborted when main cancels the job. */
  signal: AbortSignal;
  /** Sends a batch to main, waiting while the window is full. */
  send(batch: DataBatch): Promise<void>;
  endBatches(): void;
  /** The batches main sends, ending when main says so. */
  batches(): AsyncIterable<DataBatch>;
  /** Passed on to main a few times a second at most. */
  progress(progress: DataProgress): void;
}

export interface DataTask<I = unknown, S = unknown> {
  input: z.ZodType<I>;
  run(input: I, context: TaskContext): Promise<S>;
}

/** Keeps a task's input and run tied to the same type in the list of tasks. */
export const dataTask = <I, S>(task: DataTask<I, S>) => task as DataTask<unknown, unknown>;

/** A failure a task reports on purpose. The code goes to main as it is. */
export class TaskFailure extends Error {
  constructor(
    readonly code: string,
    readonly position?: DataPosition,
  ) {
    super(code);
    this.name = 'TaskFailure';
  }
}

export interface DataHostOptions {
  port: DataHostPort;
  tasks: Readonly<Record<string, DataTask>>;
  /** The process cannot go on: main sent what it never sends. */
  onFatal: () => void;
  aliveIntervalMs?: number;
  now?: () => number;
}

const CANCELLED = 'cancelled';

/** Batches from main, waiting for the task to take them. Credit follows what it takes. */
class Inbox {
  private readonly held: DataBatch[] = [];
  private wake: (() => void) | undefined;
  private ended = false;

  constructor(private readonly grant: (count: number) => void) {}

  get size(): number {
    return this.held.length;
  }

  add(batch: DataBatch): void {
    this.held.push(batch);
    this.wake?.();
  }

  end(): void {
    this.ended = true;
    this.wake?.();
  }

  async *read(signal: AbortSignal): AsyncGenerator<DataBatch> {
    signal.addEventListener('abort', () => this.wake?.());
    for (;;) {
      if (signal.aborted) throw new TaskFailure(CANCELLED);
      const next = this.held.shift();
      if (next) {
        yield next;
        this.grant(1);
      } else if (this.ended) {
        return;
      } else {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
      }
    }
  }
}

/** Answers main until the task ends. The process ends when main ends it. */
export function runDataHost({
  port,
  tasks,
  onFatal,
  aliveIntervalMs = ALIVE_INTERVAL_MS,
  now = Date.now,
}: DataHostOptions): void {
  const abort = new AbortController();
  const sendGate = new CreditGate();
  const inbox = new Inbox((count) => {
    port.postMessage({ type: 'credit', count });
  });
  let started = false;
  let nextSeq = 0;
  let nextInbound = 0;
  let lastProgress = 0;

  const context: TaskContext = {
    signal: abort.signal,
    send: async (batch) => {
      await sendGate.take();
      port.postMessage({ type: 'batch', seq: nextSeq, ...batch });
      nextSeq += 1;
    },
    endBatches: () => {
      port.postMessage({ type: 'endBatches' });
    },
    batches: () => {
      port.postMessage({ type: 'credit', count: DATA_CREDIT_WINDOW });
      return inbox.read(abort.signal);
    },
    progress: (progress) => {
      const time = now();
      if (time - lastProgress < PROGRESS_INTERVAL_MS) return;
      lastProgress = time;
      port.postMessage({ type: 'progress', progress });
    },
  };

  const report = (error: unknown) => {
    if (abort.signal.aborted) port.postMessage({ type: 'failed', code: CANCELLED });
    else if (error instanceof TaskFailure) {
      port.postMessage({
        type: 'failed',
        code: error.code,
        ...(error.position && { position: error.position }),
      });
    } else if (error instanceof FileFormatError) {
      port.postMessage({ type: 'failed', code: error.code, position: error.position });
    } else {
      port.postMessage({ type: 'failed', code: 'internal' });
    }
  };

  const start = (name: string, raw: unknown) => {
    const task = Object.hasOwn(tasks, name) ? tasks[name] : undefined;
    const input = task?.input.safeParse(raw);
    if (!task || !input?.success) {
      onFatal();
      return;
    }
    void task
      .run(input.data, context)
      .then((summary) => {
        port.postMessage({ type: 'done', summary });
      })
      .catch(report);
  };

  const handle = (message: DataHostRequest) => {
    switch (message.type) {
      case 'start':
        if (started) onFatal();
        started = true;
        start(message.task, message.input);
        return;
      case 'batch':
        if (message.seq !== nextInbound || inbox.size >= DATA_CREDIT_WINDOW) {
          onFatal();
          return;
        }
        nextInbound += 1;
        inbox.add({
          documents: message.documents,
          bytes: message.bytes,
          ...(message.section !== undefined && { section: message.section }),
        });
        return;
      case 'endBatches':
        inbox.end();
        return;
      case 'credit':
        sendGate.grant(message.count);
        return;
      case 'cancel':
        abort.abort();
        sendGate.close(new TaskFailure(CANCELLED));
    }
  };

  port.onMessage((raw) => {
    const parsed = DataHostRequestSchema.safeParse(raw);
    if (parsed.success) handle(parsed.data);
    else onFatal();
  });
  setInterval(() => {
    port.postMessage({ type: 'alive' });
  }, aliveIntervalMs).unref();
  port.postMessage({ type: 'ready' });
}
