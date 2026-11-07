// SPDX-License-Identifier: GPL-3.0-or-later

import { BsonDocumentSplitter, CreditGate, FileFormatError } from '@burrowly/core';
import {
  DATA_BATCH_LARGEST_BYTES,
  DATA_CREDIT_WINDOW,
  DataHostMessageSchema,
  type DataBatch,
  type DataHostMessage,
  type DataHostRequest,
  type DataPosition,
  type DataProgress,
} from '@burrowly/shared';
import type { z } from 'zod';
import type { Logger } from '../logger';

/*
 * One data host, seen from main: a utility process that does the file work
 * of one job, and then ends. It parses files from anyone, so main treats it
 * as untrusted. A message that does not fit, a batch sent without credit or
 * with wrong lengths, or a summary of the wrong shape ends the job. So does
 * silence: the host says it is alive on a timer, and a host stuck in a loop
 * cannot. A crash takes down one job and nothing else.
 *
 * Documents move in batches under a credit window, in either direction, so
 * neither side can run ahead of the other: what a job holds in memory does
 * not depend on the size of its file or collection.
 */

const DEFAULT_READY_TIMEOUT_MS = 15_000;
const DEFAULT_CANCEL_GRACE_MS = 2_000;
const DEFAULT_TICK_MS = 5_000;
/**
 * Ticks without a message before the host counts as stuck. Counted in ticks,
 * not by the clock, so that a computer waking from sleep does not look like
 * a host that went silent.
 */
const DEFAULT_SILENT_TICKS = 6;

/** The utility process, behind the few operations main uses. */
export interface DataChild {
  postMessage(message: DataHostRequest): void;
  onMessage(listener: (message: unknown) => void): void;
  onExit(listener: (code: number) => void): void;
  kill(): void;
}

export type DataHostEndReason = 'crashed' | 'stalled' | 'protocolError' | 'cancelled';

export type DataHostOutcome<S> =
  | { kind: 'done'; summary: S }
  | { kind: 'failed'; code: string; position?: DataPosition }
  | { kind: 'ended'; reason: DataHostEndReason };

export interface DataHostOptions {
  fork: () => DataChild;
  logger: Logger;
  readyTimeoutMs?: number;
  cancelGraceMs?: number;
  tickMs?: number;
  silentTicks?: number;
}

export interface DataRunHandlers {
  /**
   * A batch from the host. They come one at a time, and the host may send
   * another only once this resolves. A rejection ends the job, and `run`
   * rejects with it.
   */
  onBatch?: (batch: DataBatch) => Promise<void>;
  onProgress?: (progress: DataProgress) => void;
}

export class DataHostError extends Error {
  constructor(readonly code: 'START_FAILED' | 'ENDED') {
    super(`Data host: ${code}`);
    this.name = 'DataHostError';
  }
}

/** Whether `bytes` is exactly `documents` BSON documents, by their lengths. */
function holdsDocuments(bytes: Uint8Array, documents: number): boolean {
  if (bytes.length > DATA_BATCH_LARGEST_BYTES) return false;
  const splitter = new BsonDocumentSplitter();
  try {
    const pieces = splitter.push(bytes);
    splitter.finish();
    return pieces.length === documents;
  } catch (error: unknown) {
    if (error instanceof FileFormatError) return false;
    throw error;
  }
}

interface Run {
  schema: z.ZodType;
  handlers: DataRunHandlers;
  resolve(outcome: DataHostOutcome<unknown>): void;
  reject(reason: unknown): void;
}

export class DataHostProcess {
  private running: Run | undefined;
  private ended = false;
  private cancelling = false;
  /** What the host may still send to main, and what main may send to it. */
  private hostCredit = 0;
  private readonly sendGate = new CreditGate();
  private sendCredit = 0;
  private nextSendSeq = 0;
  private nextHostSeq = 0;
  private hostFinishedBatches = false;
  /** Batches run one after another; this is the end of that line. */
  private batchLine: Promise<void> = Promise.resolve();
  private silentTicks = 0;
  private tick: ReturnType<typeof setInterval> | undefined;
  private cancelTimer: ReturnType<typeof setTimeout> | undefined;

  private constructor(
    private readonly child: DataChild,
    private readonly options: DataHostOptions,
  ) {}

  /** Starts a host and waits until it is ready. */
  static start(options: DataHostOptions): Promise<DataHostProcess> {
    const child = options.fork();
    const host = new DataHostProcess(child, options);
    return new Promise((resolve, reject) => {
      let ready = false;
      const fail = () => {
        clearTimeout(timer);
        host.finish('crashed');
        reject(new DataHostError('START_FAILED'));
      };
      const timer = setTimeout(() => {
        options.logger.warn('data_host.start_timeout');
        fail();
      }, options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS);

      child.onMessage((raw) => {
        if (ready) {
          host.receive(raw);
          return;
        }
        const parsed = DataHostMessageSchema.safeParse(raw);
        if (!parsed.success || parsed.data.type !== 'ready') {
          fail();
          return;
        }
        ready = true;
        clearTimeout(timer);
        host.watch();
        resolve(host);
      });
      child.onExit((code) => {
        if (ready) host.exited(code);
        else fail();
      });
    });
  }

  /**
   * Runs one task, once. The outcome comes when the host reports one, or
   * when the job ends without it. Either way the host then ends.
   */
  run<S>(
    task: string,
    input: unknown,
    summary: z.ZodType<S>,
    handlers: DataRunHandlers = {},
  ): Promise<DataHostOutcome<S>> {
    if (this.running || this.ended) return Promise.reject(new DataHostError('ENDED'));
    return new Promise((resolve, reject) => {
      this.running = {
        schema: summary,
        handlers,
        resolve: (outcome) => resolve(outcome as DataHostOutcome<S>),
        reject,
      };
      this.child.postMessage({ type: 'start', task, input });
      if (handlers.onBatch) {
        this.hostCredit = DATA_CREDIT_WINDOW;
        this.child.postMessage({ type: 'credit', count: DATA_CREDIT_WINDOW });
      }
    });
  }

  /** Sends a batch to the host, waiting while the window is full. */
  async send(batch: DataBatch): Promise<void> {
    await this.sendGate.take();
    this.sendCredit -= 1;
    this.child.postMessage({ type: 'batch', seq: this.nextSendSeq, ...batch });
    this.nextSendSeq += 1;
  }

  /** There are no more batches for the host. */
  endBatches(): void {
    if (!this.ended) this.child.postMessage({ type: 'endBatches' });
  }

  /** Asks the host to stop; if it has not within the grace period, it is killed. */
  cancel(): void {
    if (this.ended || this.cancelling) return;
    this.cancelling = true;
    this.child.postMessage({ type: 'cancel' });
    this.sendGate.close(new DataHostError('ENDED'));
    this.cancelTimer = setTimeout(() => {
      this.finish('cancelled');
    }, this.options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS);
  }

  private watch(): void {
    this.tick = setInterval(() => {
      this.silentTicks += 1;
      if (this.silentTicks >= (this.options.silentTicks ?? DEFAULT_SILENT_TICKS)) {
        this.finish('stalled');
      }
    }, this.options.tickMs ?? DEFAULT_TICK_MS);
  }

  private receive(raw: unknown): void {
    if (this.ended) return;
    this.silentTicks = 0;
    const parsed = DataHostMessageSchema.safeParse(raw);
    if (!parsed.success) {
      this.finish('protocolError');
      return;
    }
    this.handle(parsed.data);
  }

  private handle(message: DataHostMessage): void {
    const run = this.running;
    switch (message.type) {
      case 'alive':
        return;
      case 'progress':
        run?.handlers.onProgress?.(message.progress);
        return;
      case 'credit':
        if (this.sendCredit + message.count > DATA_CREDIT_WINDOW) {
          this.finish('protocolError');
          return;
        }
        this.sendCredit += message.count;
        this.sendGate.grant(message.count);
        return;
      case 'batch':
        this.batch(message);
        return;
      case 'endBatches':
        this.hostFinishedBatches = true;
        return;
      case 'done':
        this.done(message.summary);
        return;
      case 'failed':
        // Batches already here are good: they were read before the fault.
        this.settleAfterBatches({
          kind: 'failed',
          code: message.code,
          ...(message.position && { position: message.position }),
        });
        return;
      case 'ready':
        this.finish('protocolError');
    }
  }

  private batch(message: Extract<DataHostMessage, { type: 'batch' }>): void {
    const onBatch = this.running?.handlers.onBatch;
    const fits =
      onBatch !== undefined &&
      !this.hostFinishedBatches &&
      this.hostCredit > 0 &&
      message.seq === this.nextHostSeq &&
      holdsDocuments(message.bytes, message.documents);
    if (!fits) {
      this.finish('protocolError');
      return;
    }
    this.hostCredit -= 1;
    this.nextHostSeq += 1;
    const { documents, bytes, first, section } = message;
    this.batchLine = this.batchLine.then(async () => {
      if (this.ended || this.cancelling) return;
      try {
        await onBatch({
          documents,
          bytes,
          ...(first !== undefined && { first }),
          ...(section !== undefined && { section }),
        });
      } catch (error: unknown) {
        const run = this.running;
        this.running = undefined;
        this.finish('cancelled');
        run?.reject(error);
        return;
      }
      if (this.ended) return;
      this.hostCredit += 1;
      this.child.postMessage({ type: 'credit', count: 1 });
    });
  }

  /** Done only counts once main has written every batch it was given. */
  private done(summary: unknown): void {
    const run = this.running;
    if (!run) {
      this.finish('protocolError');
      return;
    }
    const parsed = run.schema.safeParse(summary);
    if (!parsed.success) {
      this.finish('protocolError');
      return;
    }
    this.settleAfterBatches({ kind: 'done', summary: parsed.data });
  }

  private settleAfterBatches(outcome: DataHostOutcome<unknown>): void {
    void this.batchLine.then(() => {
      const run = this.running;
      this.running = undefined;
      this.finish(undefined);
      run?.resolve(outcome);
    });
  }

  private exited(code: number): void {
    if (this.ended) return;
    this.options.logger.warn('data_host.exited', { code });
    this.finish(this.cancelling ? 'cancelled' : 'crashed');
  }

  /** Ends the host, for the given reason if it did not end by reporting an outcome. */
  private finish(reason: DataHostEndReason | undefined): void {
    if (this.ended) return;
    this.ended = true;
    clearInterval(this.tick);
    clearTimeout(this.cancelTimer);
    this.sendGate.close(new DataHostError('ENDED'));
    if (reason && reason !== 'cancelled') this.options.logger.warn('data_host.ended', { reason });
    this.child.kill();
    const run = this.running;
    if (reason && run) {
      this.running = undefined;
      // A batch being written finishes first, so that the counts are true.
      void this.batchLine.then(() => {
        run.resolve({ kind: 'ended', reason });
      });
    }
  }
}
