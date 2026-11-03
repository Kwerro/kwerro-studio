// SPDX-License-Identifier: GPL-3.0-or-later

import { argument, drive, request, requestFlow, type Flow } from './call';
import { EXPLAINS, explainCommand, explainVerbosity, type Verbosity } from './explain';
import { SHELL_TEXT } from './shell-text';

/*
 * A cursor over a find or an aggregate. Nothing is read until it is: options
 * set by its builder methods (`sort`, `limit`, …) go with the first read.
 * The server cursor lives in main, which closes it when the input that opened
 * it ends, unless it is the cursor `it` goes on with.
 */

/** Documents read per call while iterating. */
const ITERATION_BATCH = 100;
/** Documents shown for a cursor, and by each `it`. */
export const SHOWN_BATCH = 20;

export type CursorSource =
  | {
      op: 'find';
      database: string;
      collection: string;
      /** The session it reads in, if any. */
      session?: string;
      filter: unknown;
      options: Record<string, unknown>;
    }
  | {
      op: 'aggregate';
      database: string;
      collection: string | null;
      session?: string;
      pipeline: unknown[];
      options: Record<string, unknown>;
    };

interface Batch {
  cursorId: string | null;
  documents: unknown[];
}

function asBatch(reply: unknown): Batch {
  const batch = reply as Partial<Batch> | null;
  return {
    cursorId: typeof batch?.cursorId === 'string' ? batch.cursorId : null,
    documents: Array.isArray(batch?.documents) ? batch.documents : [],
  };
}

const wholeNumber = (name: string, value: unknown, min: number): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    throw new TypeError(`${name}() takes a whole number of at least ${min}.`);
  }
  return value;
};

/** Documents a cursor shows at once, and whether it has more for `it`. */
export interface ShownBatch {
  documents: unknown[];
  more: boolean;
}

export const HAS_NEXT = Symbol('hasNext');
export const SHIFT = Symbol('shift');
export const TAKE = Symbol('take');

export class Cursor {
  readonly #source: CursorSource;
  /** Main's id; undefined until the first read, null once the server has no more. */
  #id: string | null | undefined;
  #buffer: unknown[] = [];
  #closed = false;
  readonly #mappers: Array<(document: unknown) => unknown> = [];
  /** Set by `db.coll.explain(…).find(…)`: the verbosity its plan is shown with. */
  [EXPLAINS]: Verbosity | undefined;

  constructor(source: CursorSource) {
    this.#source = source;
  }

  #option(name: string, value: unknown): this {
    if (this.#id !== undefined || this.#closed) {
      throw new Error(`Set ${name}() before reading from the cursor.`);
    }
    this.#source.options[name] = value;
    return this;
  }

  sort(sort: unknown): this {
    return this.#option('sort', sort);
  }
  projection(projection: unknown): this {
    return this.#option('projection', projection);
  }
  project(projection: unknown): this {
    return this.#option('projection', projection);
  }
  skip(count: unknown): this {
    return this.#option('skip', wholeNumber('skip', count, 0));
  }
  limit(count: unknown): this {
    return this.#option('limit', wholeNumber('limit', count, 0));
  }
  batchSize(size: unknown): this {
    return this.#option('batchSize', wholeNumber('batchSize', size, 1));
  }
  hint(hint: unknown): this {
    return this.#option('hint', hint);
  }
  collation(collation: unknown): this {
    return this.#option('collation', collation);
  }
  comment(comment: unknown): this {
    return this.#option('comment', comment);
  }
  maxTimeMS(ms: unknown): this {
    return this.#option('maxTimeMS', wholeNumber('maxTimeMS', ms, 1));
  }
  min(bound: unknown): this {
    return this.#option('min', bound);
  }
  max(bound: unknown): this {
    return this.#option('max', bound);
  }
  returnKey(enabled: unknown = true): this {
    return this.#option('returnKey', Boolean(enabled));
  }
  showRecordId(enabled: unknown = true): this {
    return this.#option('showRecordId', Boolean(enabled));
  }
  allowDiskUse(enabled: unknown = true): this {
    return this.#option('allowDiskUse', Boolean(enabled));
  }
  readConcern(level: unknown): this {
    return this.#option('readConcern', { level });
  }
  /**
   * What the server does to run this find or aggregate (with `executionStats`
   * or `allPlansExecution`, what it did), as an `explain` command main checks.
   */
  explain(verbosity?: unknown): unknown {
    if (this.#id !== undefined || this.#closed) {
      throw new Error('Explain a cursor before reading from it.');
    }
    const source = this.#source;
    // The time limit and read concern go on the explain; main sets the comment.
    const options = { ...source.options };
    const { maxTimeMS, readConcern } = options;
    for (const name of ['maxTimeMS', 'readConcern', 'comment']) delete options[name];
    const explained =
      source.op === 'find'
        ? { find: source.collection, filter: source.filter, ...options }
        : { aggregate: source.collection ?? 1, pipeline: source.pipeline, cursor: {}, ...options };
    return explainCommand(source.database, explained, explainVerbosity(verbosity), {
      ...(maxTimeMS !== undefined && { maxTimeMS }),
      ...(readConcern !== undefined && { readConcern }),
    });
  }

  /** Every document shown is pretty already. */
  pretty(): this {
    return this;
  }

  /** Changes each document as it is read, as mongosh does: returns this cursor. */
  map(fn: unknown): this {
    if (typeof fn !== 'function') throw new TypeError('map() takes a function.');
    this.#mappers.push(fn as (document: unknown) => unknown);
    return this;
  }

  #apply(document: unknown): unknown {
    return this.#mappers.reduce((value, fn) => fn(value), document);
  }

  #take(reply: unknown): void {
    const batch = asBatch(reply);
    this.#id = batch.cursorId;
    this.#buffer.push(...batch.documents);
  }

  /** Reads until `want` documents wait, or the server has no more. */
  *#fill(want: number, keep: boolean): Flow<void> {
    if (this.#closed) return;
    const batchSize = Math.min(Math.max(want - this.#buffer.length, 1), 1_000);
    if (this.#id === undefined) {
      const source = this.#source;
      const options = argument('options', source.options);
      this.#take(
        yield request(
          source.op === 'find'
            ? {
                op: 'find',
                database: source.database,
                collection: source.collection,
                ...(source.session !== undefined && { session: source.session }),
                filter: argument('filter', source.filter),
                options,
                batchSize,
                keep,
              }
            : {
                op: 'aggregate',
                database: source.database,
                collection: source.collection,
                ...(source.session !== undefined && { session: source.session }),
                pipeline: argument('pipeline', source.pipeline),
                options,
                batchSize,
                keep,
              },
        ),
      );
    } else if (this.#buffer.length < want && this.#id !== null) {
      this.#take(yield request({ op: 'cursorMore', cursorId: this.#id, batchSize, keep }));
    } else if (keep && this.#id !== null) {
      yield request({ op: 'cursorKeep', cursorId: this.#id });
    }
  }

  *[HAS_NEXT](): Flow<boolean> {
    if (this.#buffer.length === 0) yield* this.#fill(ITERATION_BATCH, false);
    return this.#buffer.length > 0;
  }

  [SHIFT](): unknown {
    return this.#apply(this.#buffer.shift());
  }

  /** Up to `count` documents for the output, keeping the cursor for `it`. */
  *[TAKE](count: number): Flow<ShownBatch> {
    yield* this.#fill(count, true);
    const documents = this.#buffer.splice(0, count).map((document) => this.#apply(document));
    return { documents, more: this.#buffer.length > 0 || typeof this.#id === 'string' };
  }

  hasNext(): boolean | Promise<boolean> {
    return drive(this[HAS_NEXT]());
  }

  next(): unknown {
    return drive(this.#next());
  }

  *#next(): Flow<unknown> {
    if (!(yield* this[HAS_NEXT]())) throw new Error('This cursor has no more documents.');
    return this[SHIFT]();
  }

  tryNext(): unknown {
    return drive(this.#tryNext());
  }

  *#tryNext(): Flow<unknown> {
    return (yield* this[HAS_NEXT]()) ? this[SHIFT]() : null;
  }

  toArray(): unknown {
    return drive(this.#toArray());
  }

  *#toArray(): Flow<unknown[]> {
    const documents: unknown[] = [];
    while (yield* this[HAS_NEXT]()) documents.push(this[SHIFT]());
    return documents;
  }

  /** Calls `fn` with each document; returning `false` stops early. */
  forEach(fn: unknown): unknown {
    if (typeof fn !== 'function') throw new TypeError('forEach() takes a function.');
    return drive(this.#forEach(fn as (document: unknown) => unknown));
  }

  *#forEach(fn: (document: unknown) => unknown): Flow<void> {
    while (yield* this[HAS_NEXT]()) {
      if (fn(this[SHIFT]()) === false) return;
    }
  }

  /** Counts the documents left, reading them all. */
  itcount(): unknown {
    return drive(this.#itcount());
  }

  *#itcount(): Flow<number> {
    let count = 0;
    while (yield* this[HAS_NEXT]()) {
      this.#buffer.shift();
      count += 1;
    }
    return count;
  }

  /** Counts what the find selects; with `applySkipLimit`, within its skip and limit. */
  count(applySkipLimit: unknown = false): unknown {
    const source = this.#source;
    if (source.op !== 'find') throw new TypeError('count() is for find cursors only.');
    const options: Record<string, unknown> = {};
    if (applySkipLimit) {
      if (source.options['skip'] !== undefined) options['skip'] = source.options['skip'];
      if (source.options['limit']) options['limit'] = source.options['limit'];
    }
    return drive(
      requestFlow({
        op: 'count',
        database: source.database,
        collection: source.collection,
        ...(source.session !== undefined && { session: source.session }),
        method: 'count',
        filter: argument('filter', source.filter),
        options: argument('options', options),
      }),
    );
  }

  size(): unknown {
    return this.count(true);
  }

  close(): unknown {
    this.#closed = true;
    this.#buffer = [];
    const id = this.#id;
    this.#id = null;
    return typeof id === 'string'
      ? drive(requestFlow({ op: 'cursorClose', cursorId: id }))
      : undefined;
  }

  isClosed(): boolean {
    return this.#closed || this.#id === null;
  }

  isExhausted(): boolean {
    return this.#buffer.length === 0 && (this.#closed || this.#id === null);
  }

  objsLeftInBatch(): number {
    return this.#buffer.length;
  }

  *[Symbol.iterator](): Generator<unknown, void, unknown> {
    for (;;) {
      const has = this.hasNext();
      if (has instanceof Promise) {
        throw new TypeError('After an await, read a cursor with for await…of.');
      }
      if (!has) return;
      yield this[SHIFT]();
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<unknown, void, unknown> {
    while (await this.hasNext()) yield this[SHIFT]();
  }

  [SHELL_TEXT](): string {
    const source = this.#source;
    const target =
      source.collection === null ? source.database : `${source.database}.${source.collection}`;
    return `${source.op === 'find' ? 'Cursor' : 'AggregationCursor'} on ${target}`;
  }
}
