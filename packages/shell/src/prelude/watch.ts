// SPDX-License-Identifier: GPL-3.0-or-later

import { argument, drive, request, requestFlow, type Flow } from './call';
import { SHELL_TEXT } from './shell-text';

/*
 * `watch()`: a change stream, kept in main, read an event at a time. `next`
 * waits for an event (Stop or the time limit ends the wait); `tryNext`
 * returns null when there is none yet. Main closes the stream when the input
 * that opened it ends, as it does a cursor.
 */

export interface ChangeStreamSource {
  database: string;
  collection: string | null;
  pipeline: unknown[];
  options: Record<string, unknown>;
}

interface Ended {
  reason: string;
  message?: string;
}

interface NextReply {
  event: unknown;
  ended?: Ended;
}

export class ChangeStream {
  readonly #source: ChangeStreamSource;
  /** Main's id; undefined until the first read. */
  #id: string | undefined;
  #closed = false;
  #ended: Ended | undefined;
  readonly #buffer: unknown[] = [];
  #resumeToken: unknown = null;

  constructor(source: ChangeStreamSource) {
    this.#source = source;
  }

  /** The next event from main: null when there is none (without `wait`) or the stream ended. */
  *#read(wait: boolean): Flow<unknown> {
    if (this.#closed) return null;
    if (this.#id === undefined) {
      const { database, collection, pipeline, options } = this.#source;
      const opened = (yield request({
        op: 'watchOpen',
        database,
        collection,
        pipeline: argument('pipeline', pipeline),
        options: argument('options', options),
      })) as { streamId?: unknown } | null;
      if (typeof opened?.streamId !== 'string') throw new Error('The change stream did not open.');
      this.#id = opened.streamId;
    }
    const reply = (yield request({ op: 'watchNext', streamId: this.#id, wait })) as NextReply;
    if (reply.ended) {
      this.#closed = true;
      this.#ended = reply.ended;
    }
    const event = reply.event ?? null;
    if (event !== null) this.#resumeToken = (event as { _id?: unknown })._id ?? null;
    return event;
  }

  *#hasNext(): Flow<boolean> {
    if (this.#buffer.length > 0) return true;
    const event = yield* this.#read(true);
    if (event === null) return false;
    this.#buffer.push(event);
    return true;
  }

  *#next(): Flow<unknown> {
    if (!(yield* this.#hasNext())) throw this.#endedError();
    return this.#buffer.shift();
  }

  *#tryNext(): Flow<unknown> {
    if (this.#buffer.length > 0) return this.#buffer.shift();
    const event = yield* this.#read(false);
    if (event === null && this.#ended) throw this.#endedError();
    return event;
  }

  #endedError(): Error {
    if (!this.#ended) return new Error('This change stream is closed.');
    const { reason, message } = this.#ended;
    return new Error(`This change stream ended (${reason})${message ? `: ${message}` : '.'}`);
  }

  /** Waits for an event; false once the stream has ended. */
  hasNext(): unknown {
    return drive(this.#hasNext());
  }

  /** Waits for the next event. */
  next(): unknown {
    return drive(this.#next());
  }

  /** The next event, or null when none has arrived yet. */
  tryNext(): unknown {
    return drive(this.#tryNext());
  }

  /** Calls `fn` with each event as it arrives, until it returns false or the stream ends. */
  forEach(fn: unknown): unknown {
    if (typeof fn !== 'function') throw new TypeError('forEach() takes a function.');
    return drive(this.#forEach(fn as (event: unknown) => unknown));
  }

  *#forEach(fn: (event: unknown) => unknown): Flow<void> {
    while (yield* this.#hasNext()) {
      if (fn(this.#buffer.shift()) === false) return;
    }
  }

  /** The `_id` of the last event read: give it to `resumeAfter` to go on from there. */
  getResumeToken(): unknown {
    return this.#resumeToken;
  }

  isClosed(): boolean {
    return this.#closed;
  }

  isExhausted(): boolean {
    return this.#closed && this.#buffer.length === 0;
  }

  close(): unknown {
    const id = this.#id;
    const wasOpen = !this.#closed && id !== undefined;
    this.#closed = true;
    return wasOpen ? drive(requestFlow({ op: 'watchClose', streamId: id })) : undefined;
  }

  *[Symbol.iterator](): Generator<unknown, void, unknown> {
    for (;;) {
      const has = this.hasNext();
      if (has instanceof Promise) {
        throw new TypeError('After an await, read a change stream with for await…of.');
      }
      if (!has) return;
      yield this.#buffer.shift();
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<unknown, void, unknown> {
    while (await this.hasNext()) yield this.#buffer.shift();
  }

  [SHELL_TEXT](): string {
    const { database, collection } = this.#source;
    const target = collection === null ? database : `${database}.${collection}`;
    return `ChangeStream on ${target}: read it with next(), tryNext() or for…of. Stop ends it.`;
  }
}
