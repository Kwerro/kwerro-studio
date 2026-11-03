// SPDX-License-Identifier: GPL-3.0-or-later

import { andThen, argument, drive, request, requestFlow, type Flow } from './call';
import { checkDatabaseName, databaseFor, databaseNamed, type Database } from './database';
import { SHELL_TEXT } from './shell-text';

/*
 * `db.getMongo()` and its sessions. A session is kept in main, by id, until
 * `endSession()`, Restart or the shell closing; `session.getDatabase(name)`
 * is a database whose every call runs in it. Transactions need a replica set
 * or a sharded cluster; `withTransaction` starts one, runs the function, and
 * commits, or aborts if it throws. It does not retry.
 */

const optionsOf = (value: unknown, method: string): Record<string, unknown> => {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${method}() takes options as an object.`);
  }
  return { ...(value as Record<string, unknown>) };
};

export class Session {
  readonly #id: string;
  #ended = false;
  #inTransaction = false;

  constructor(id: string) {
    this.#id = id;
  }

  #check(): void {
    if (this.#ended) throw new Error('This session has ended.');
  }

  /** A database whose reads and writes run in this session, and in its transaction. */
  getDatabase(name: unknown): Database {
    this.#check();
    return databaseFor(checkDatabaseName(name), this.#id);
  }

  *#transaction(action: 'start' | 'commit' | 'abort', options: unknown = {}): Flow<void> {
    this.#check();
    yield request({
      op: 'transaction',
      session: this.#id,
      action,
      options: argument('options', optionsOf(options, `${action}Transaction`)),
    });
    this.#inTransaction = action === 'start';
  }

  /** Starts a transaction: `{ readConcern, writeConcern, maxCommitTimeMS }`. */
  startTransaction(options?: unknown): unknown {
    return drive(this.#transaction('start', options));
  }

  commitTransaction(): unknown {
    return drive(this.#transaction('commit'));
  }

  abortTransaction(): unknown {
    return drive(this.#transaction('abort'));
  }

  /** Starts a transaction, runs `fn(session)`, and commits; aborts and throws if `fn` throws. */
  withTransaction(fn: unknown, options?: unknown): unknown {
    if (typeof fn !== 'function') throw new TypeError('withTransaction() takes a function.');
    return drive(this.#withTransaction(fn as (session: Session) => unknown, options));
  }

  *#withTransaction(fn: (session: Session) => unknown, options: unknown): Flow<unknown> {
    yield* this.#transaction('start', options);
    let result: unknown;
    try {
      result = fn(this);
      // A function that awaits returns a promise: its value, once it settles.
      if (result instanceof Promise) result = yield result;
    } catch (error: unknown) {
      if (this.#inTransaction) {
        try {
          yield* this.#transaction('abort');
        } catch {
          // The error that stopped the function is the one to show.
        }
      }
      throw error;
    }
    yield* this.#transaction('commit');
    return result;
  }

  /** Ends the session; a transaction still open is aborted. */
  endSession(): unknown {
    if (this.#ended) return undefined;
    this.#ended = true;
    this.#inTransaction = false;
    return drive(requestFlow({ op: 'sessionEnd', session: this.#id }));
  }

  hasEnded(): boolean {
    return this.#ended;
  }

  [SHELL_TEXT](): string {
    if (this.#ended) return 'Session (ended)';
    return this.#inTransaction ? 'Session, in a transaction' : 'Session';
  }
}

/** The shell's connection, as `db.getMongo()` returns it. */
export class Mongo {
  /** A session for transactions: `{ causalConsistency }`. */
  startSession(options?: unknown): unknown {
    const reply = drive(
      requestFlow({
        op: 'sessionStart',
        options: argument('options', optionsOf(options, 'startSession')),
      }),
    );
    return andThen(reply, (opened) => {
      const id = (opened as { sessionId?: unknown } | null)?.sessionId;
      if (typeof id !== 'string') throw new Error('The session did not start.');
      return new Session(id);
    });
  }

  getDB(name: unknown): Database {
    return databaseNamed(checkDatabaseName(name));
  }

  getDBNames(): unknown {
    return andThen(drive(requestFlow({ op: 'listDatabases' })), (reply) => {
      const list = (reply as { databases?: unknown } | null)?.databases;
      return (Array.isArray(list) ? list : []).map((entry) =>
        String((entry as { name?: unknown }).name),
      );
    });
  }

  [SHELL_TEXT](): string {
    return 'Mongo: the shell’s connection. Type db.getMongo().help() for its methods.';
  }
}
