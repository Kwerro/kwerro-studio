// SPDX-License-Identifier: GPL-3.0-or-later

import { drive, requestFlow } from './call';
import type { Database } from './database';

/*
 * `show dbs`, `show collections`, `show users`, `show roles` and `show
 * profile`. The engine turns the words into a call of `show("dbs")`.
 * Databases and collections are printed, one a line; users and roles are
 * shown as documents; `show profile` is a cursor of the latest profiled
 * operations.
 */

const UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];

function size(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 2)} ${UNITS[unit] ?? 'B'}`;
}

type Print = (line: string) => void;

function printLines(print: Print, rows: Array<[string, string]>): void {
  const width = Math.max(0, ...rows.map(([name]) => name.length));
  for (const [name, detail] of rows) print(detail ? `${name.padEnd(width)}  ${detail}` : name);
}

/** Follows a call's result, now or once its promise settles. */
function andThen(result: unknown, next: (value: unknown) => unknown): unknown {
  return result instanceof Promise ? result.then(next) : next(result);
}

/** Prints once a call's result is here, now or after its promise. */
function after(result: unknown, use: (value: unknown) => void): unknown {
  if (result instanceof Promise) return result.then(use);
  use(result);
  return undefined;
}

function databases(print: Print, reply: unknown): void {
  const list = (reply as { databases?: unknown } | null)?.databases;
  printLines(
    print,
    (Array.isArray(list) ? list : []).map((entry) => {
      const { name, sizeOnDisk } = (entry ?? {}) as { name?: unknown; sizeOnDisk?: unknown };
      return [String(name), sizeOnDisk === undefined ? '' : size(Number(sizeOnDisk))];
    }),
  );
}

/** `print` is the bridge's, so a user's own `print` does not change what is listed. */
export function show(what: string, database: Database, print: Print): unknown {
  switch (what) {
    case 'dbs':
    case 'databases':
      return after(drive(requestFlow({ op: 'listDatabases' })), (reply) => databases(print, reply));
    case 'collections':
    case 'tables':
      return after(database.getCollectionNames(), (names) =>
        printLines(
          print,
          (Array.isArray(names) ? names : []).map((name) => [String(name), '']),
        ),
      );
    case 'profile':
      return database.getCollection('system.profile').find({}).sort({ ts: -1 }).limit(5);
    case 'users':
      return andThen(database.getUsers(), (reply) =>
        Array.isArray((reply as { users?: unknown } | null)?.users)
          ? (reply as { users: unknown[] }).users
          : [],
      );
    case 'roles':
      return database.getRoles();
    default:
      throw new Error(
        `Burrowly cannot show "${what}". Try show dbs, collections, users, roles or profile.`,
      );
  }
}
