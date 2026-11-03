// SPDX-License-Identifier: GPL-3.0-or-later

import { argument, drive, requestFlow } from './call';
import { SHELL_TEXT } from './shell-text';

/*
 * `cursor.explain(…)` and `db.coll.explain(…)`: what the server does to run a
 * read, as an `explain` command. Main's command table lets it wrap reads
 * only (find, aggregate without $out or $merge, count, distinct). Plans are
 * plain documents user code can read; the ones made here are remembered, so
 * the output shows them in the plan view.
 */

export const VERBOSITIES = ['queryPlanner', 'executionStats', 'allPlansExecution'] as const;
export type Verbosity = (typeof VERBOSITIES)[number];

/** Marks a cursor from `db.coll.explain()`: showing it shows its plan. */
export const EXPLAINS = Symbol('explains');

const plans = new WeakMap<object, Verbosity>();

/** The verbosity of a plan made here, or undefined for any other value. */
export function planVerbosity(value: unknown): Verbosity | undefined {
  return typeof value === 'object' && value !== null ? plans.get(value) : undefined;
}

/** `true` is every plan with its statistics, `false` or nothing the chosen plan only. */
export function explainVerbosity(value: unknown): Verbosity {
  if (value === undefined || value === false) return 'queryPlanner';
  if (value === true) return 'allPlansExecution';
  if (typeof value === 'string' && (VERBOSITIES as readonly string[]).includes(value)) {
    return value as Verbosity;
  }
  throw new TypeError(`explain() takes one of ${VERBOSITIES.join(', ')}, or true or false.`);
}

/** Sends `{ explain: explained, verbosity }`; its plan, now or once its promise settles. */
export function explainCommand(
  database: string,
  explained: Record<string, unknown>,
  verbosity: Verbosity,
  outer: Record<string, unknown> = {},
): unknown {
  const reply = drive(
    requestFlow({
      op: 'runCommand',
      database,
      command: argument('command', { explain: explained, verbosity, ...outer }),
    }),
  );
  const plan = (value: unknown): unknown => {
    if (typeof value !== 'object' || value === null) return value;
    const copy = { ...(value as Record<string, unknown>) };
    delete copy['$clusterTime'];
    delete copy['operationTime'];
    plans.set(copy, verbosity);
    return copy;
  };
  return reply instanceof Promise ? reply.then(plan) : plan(reply);
}

/** What `db.coll.explain()` needs of a collection. */
export interface Explained {
  getName(): string;
  getDB(): { getName(): string };
  find(filter?: unknown, projection?: unknown, options?: unknown): { [EXPLAINS]?: Verbosity };
  aggregate(pipeline?: unknown, ...rest: unknown[]): { explain(verbosity?: unknown): unknown };
}

const optionsOf = (value: unknown): Record<string, unknown> => {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Options must be an object.');
  }
  return { ...(value as Record<string, unknown>) };
};

/** `db.coll.explain(verbosity)`: the reads of a collection, explained rather than run. */
export class Explainable {
  readonly #collection: Explained;
  #verbosity: Verbosity;

  constructor(collection: Explained, verbosity: unknown) {
    this.#collection = collection;
    this.#verbosity = explainVerbosity(verbosity);
  }

  getVerbosity(): Verbosity {
    return this.#verbosity;
  }

  setVerbosity(verbosity: unknown): void {
    this.#verbosity = explainVerbosity(verbosity);
  }

  /** A cursor whose plan is shown; its builder methods (`sort`, `limit`, …) still apply. */
  find(filter?: unknown, projection?: unknown, options?: unknown): unknown {
    const cursor = this.#collection.find(filter, projection, options);
    cursor[EXPLAINS] = this.#verbosity;
    return cursor;
  }

  aggregate(pipeline?: unknown, ...rest: unknown[]): unknown {
    return this.#collection.aggregate(pipeline, ...rest).explain(this.#verbosity);
  }

  count(filter: unknown = {}, options?: unknown): unknown {
    const { maxTimeMS, ...rest } = optionsOf(options);
    return this.#explain({ count: this.#collection.getName(), query: filter, ...rest }, maxTimeMS);
  }

  distinct(field: unknown, filter: unknown = {}, options?: unknown): unknown {
    if (typeof field !== 'string' || field === '') {
      throw new TypeError('distinct() takes a field name.');
    }
    const { maxTimeMS, ...rest } = optionsOf(options);
    return this.#explain(
      { distinct: this.#collection.getName(), key: field, query: filter, ...rest },
      maxTimeMS,
    );
  }

  #explain(explained: Record<string, unknown>, maxTimeMS: unknown): unknown {
    return explainCommand(
      this.#collection.getDB().getName(),
      explained,
      this.#verbosity,
      maxTimeMS === undefined ? {} : { maxTimeMS },
    );
  }

  [SHELL_TEXT](): string {
    return `Explainable(${this.#collection.getDB().getName()}.${this.#collection.getName()})`;
  }
}
