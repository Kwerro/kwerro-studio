// SPDX-License-Identifier: GPL-3.0-or-later

import { SHELL_TEXT } from './shell-text';

/*
 * `initializeOrderedBulkOp()` and `initializeUnorderedBulkOp()`: writes
 * collected here, then sent by `execute()` as one `bulkWrite`, which main
 * checks and runs as it runs any other (a destructive one asks first).
 */

type Operation = Record<string, Record<string, unknown>>;

/** What a bulk builder needs of its collection. */
export interface BulkTarget {
  getFullName(): string;
  bulkWrite(operations: unknown, options?: unknown): unknown;
}

/** How BulkFind adds its write; not a method user code sees. */
const ADD = Symbol('add');

/** The most writes one builder collects; past it, run `execute()` and start another. */
const MAX_OPERATIONS = 100_000;

export class Bulk {
  readonly #target: BulkTarget;
  readonly #ordered: boolean;
  readonly #operations: Operation[] = [];
  #executed = false;

  constructor(target: BulkTarget, ordered: boolean) {
    this.#target = target;
    this.#ordered = ordered;
  }

  [ADD](operation: Operation): void {
    if (this.#executed) throw new Error('This bulk operation has run already; start another.');
    if (this.#operations.length >= MAX_OPERATIONS) {
      throw new RangeError(`A bulk operation takes at most ${MAX_OPERATIONS} writes.`);
    }
    this.#operations.push(operation);
  }

  insert(document: unknown): this {
    if (typeof document !== 'object' || document === null || Array.isArray(document)) {
      throw new TypeError('insert() takes a document.');
    }
    this[ADD]({ insertOne: { document } });
    return this;
  }

  /** The documents the next update, replace or delete applies to. */
  find(filter: unknown): BulkFind {
    if (typeof filter !== 'object' || filter === null || Array.isArray(filter)) {
      throw new TypeError('find() takes a filter document.');
    }
    return new BulkFind(this, filter);
  }

  /** Sends the writes as one `bulkWrite`; a write concern given is the server's default here. */
  execute(): unknown {
    if (this.#executed) throw new Error('This bulk operation has run already; start another.');
    if (this.#operations.length === 0) throw new Error('This bulk operation has no writes.');
    this.#executed = true;
    return this.#target.bulkWrite(this.#operations, { ordered: this.#ordered });
  }

  getOperations(): unknown[] {
    return this.#operations.map((operation) => ({ ...operation }));
  }

  toJSON(): Record<string, unknown> {
    return { ordered: this.#ordered, operations: this.#operations.length };
  }

  [SHELL_TEXT](): string {
    const kind = this.#ordered ? 'OrderedBulkOp' : 'UnorderedBulkOp';
    return `${kind} on ${this.#target.getFullName()}: ${this.#operations.length} writes`;
  }
}

/** `bulk.find(filter)`: options first (`upsert`, `collation`, …), then one write. */
export class BulkFind {
  readonly #bulk: Bulk;
  readonly #filter: unknown;
  readonly #options: Record<string, unknown> = {};

  constructor(bulk: Bulk, filter: unknown) {
    this.#bulk = bulk;
    this.#filter = filter;
  }

  upsert(): this {
    this.#options['upsert'] = true;
    return this;
  }

  collation(collation: unknown): this {
    this.#options['collation'] = collation;
    return this;
  }

  hint(hint: unknown): this {
    this.#options['hint'] = hint;
    return this;
  }

  arrayFilters(filters: unknown): this {
    if (!Array.isArray(filters)) throw new TypeError('arrayFilters() takes an array.');
    this.#options['arrayFilters'] = filters;
    return this;
  }

  #write(kind: string, fields: Record<string, unknown>, allowed: readonly string[]): Bulk {
    const options = Object.fromEntries(
      Object.entries(this.#options).filter(([name]) => allowed.includes(name)),
    );
    this.#bulk[ADD]({ [kind]: { filter: this.#filter, ...fields, ...options } });
    return this.#bulk;
  }

  updateOne(update: unknown): Bulk {
    return this.#write('updateOne', { update }, ['upsert', 'collation', 'hint', 'arrayFilters']);
  }

  /** Every document the filter selects. */
  update(update: unknown): Bulk {
    return this.#write('updateMany', { update }, ['upsert', 'collation', 'hint', 'arrayFilters']);
  }

  replaceOne(replacement: unknown): Bulk {
    return this.#write('replaceOne', { replacement }, ['upsert', 'collation', 'hint']);
  }

  deleteOne(): Bulk {
    return this.#write('deleteOne', {}, ['collation', 'hint']);
  }

  /** Every document the filter selects. */
  delete(): Bulk {
    return this.#write('deleteMany', {}, ['collation', 'hint']);
  }

  removeOne(): Bulk {
    return this.deleteOne();
  }

  remove(): Bulk {
    return this.delete();
  }

  [SHELL_TEXT](): string {
    return 'BulkFind';
  }
}
