// SPDX-License-Identifier: GPL-3.0-or-later

import { argument, drive, requestFlow } from './call';
import { Cursor } from './cursor';
import { SHELL_TEXT } from './shell-text';

/*
 * `db` and its collections. `db.orders` and `db.getCollection("orders")`
 * name a collection; `db.orders.archive` names `orders.archive`. Each
 * method sends one fixed operation to main, which runs it on the shell's
 * connection with a server time limit; nothing here touches a server.
 */

/** Characters a database name may not hold (the server's rules). */
const DATABASE_FORBIDDEN = /[/\\. "$*<>:|?\0]/;

export function checkDatabaseName(name: unknown): string {
  if (
    typeof name !== 'string' ||
    name === '' ||
    name.length > 63 ||
    DATABASE_FORBIDDEN.test(name)
  ) {
    throw new TypeError(`Not a valid database name: ${JSON.stringify(String(name))}.`);
  }
  return name;
}

function checkCollectionName(name: unknown): string {
  if (typeof name !== 'string' || name === '' || name.length > 255 || name.includes('\0')) {
    throw new TypeError(`Not a valid collection name: ${JSON.stringify(String(name))}.`);
  }
  if (name.startsWith('$') || name.startsWith('.') || name.endsWith('.')) {
    throw new TypeError(`Not a valid collection name: ${JSON.stringify(name)}.`);
  }
  return name;
}

const call = (operation: Record<string, unknown>): unknown => drive(requestFlow(operation));

/** Follows a call's result, now or once its promise settles. */
function andThen<T>(result: unknown, next: (value: unknown) => T): T | Promise<T> {
  return result instanceof Promise ? result.then(next) : next(result);
}

const asObject = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

/** Options given as a plain object, or none. */
function optionsArgument(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Options must be an object.');
  }
  return { ...(value as Record<string, unknown>) };
}

/**
 * Methods and properties of the objects themselves; any other name is a
 * collection. Methods are bound to the object, because its private fields
 * cannot be read through the proxy.
 */
function namesCollections<T extends object>(target: T, collection: (name: string) => unknown): T {
  return new Proxy(target, {
    get: (object, key) => {
      if (typeof key === 'string' && !(key in object)) return collection(key);
      const value = Reflect.get(object, key, object) as unknown;
      return typeof value === 'function' ? (value as () => unknown).bind(object) : value;
    },
  });
}

export class Collection {
  readonly #database: Database;
  readonly #name: string;

  constructor(database: Database, name: string) {
    this.#database = database;
    this.#name = checkCollectionName(name);
  }

  get #target() {
    return { database: this.#database.getName(), collection: this.#name };
  }

  getName(): string {
    return this.#name;
  }

  getFullName(): string {
    return `${this.#database.getName()}.${this.#name}`;
  }

  getDB(): Database {
    return this.#database;
  }

  getCollection(name: unknown): Collection {
    return this.#database.getCollection(`${this.#name}.${checkCollectionName(name)}`);
  }

  find(filter: unknown = {}, projection?: unknown, options?: unknown): Cursor {
    const merged = optionsArgument(options);
    if (projection !== undefined && projection !== null) merged['projection'] = projection;
    return new Cursor({ op: 'find', ...this.#target, filter, options: merged });
  }

  findOne(filter: unknown = {}, projection?: unknown, options?: unknown): unknown {
    const cursor = this.find(filter, projection, { ...optionsArgument(options), limit: 1 });
    return andThen(cursor.hasNext(), (has) => (has ? cursor.next() : null));
  }

  /** `aggregate([stages], options)`, or the stages one by one as arguments. */
  aggregate(pipeline: unknown = [], ...rest: unknown[]): Cursor {
    const stages = Array.isArray(pipeline) ? pipeline : [pipeline, ...rest];
    const options = Array.isArray(pipeline) ? optionsArgument(rest[0]) : {};
    return new Cursor({ op: 'aggregate', ...this.#target, pipeline: stages, options });
  }

  #count(method: string, filter: unknown, options: unknown): unknown {
    return call({
      op: 'count',
      ...this.#target,
      method,
      filter: argument('filter', filter),
      options: argument('options', optionsArgument(options)),
    });
  }

  countDocuments(filter: unknown = {}, options?: unknown): unknown {
    return this.#count('countDocuments', filter, options);
  }

  estimatedDocumentCount(options?: unknown): unknown {
    return this.#count('estimatedDocumentCount', {}, options);
  }

  /** Deprecated in mongosh; counts what the filter selects. */
  count(filter: unknown = {}, options?: unknown): unknown {
    return this.#count('count', filter, options);
  }

  distinct(field: unknown, filter: unknown = {}, options?: unknown): unknown {
    if (typeof field !== 'string' || field === '') {
      throw new TypeError('distinct() takes a field name.');
    }
    return call({
      op: 'distinct',
      ...this.#target,
      field,
      filter: argument('filter', filter),
      options: argument('options', optionsArgument(options)),
    });
  }

  getIndexes(): unknown {
    return call({ op: 'listIndexes', ...this.#target });
  }

  getIndexSpecs(): unknown {
    return this.getIndexes();
  }

  getIndices(): unknown {
    return this.getIndexes();
  }

  getIndexKeys(): unknown {
    return andThen(this.getIndexes(), (indexes) =>
      (Array.isArray(indexes) ? indexes : []).map((index) => asObject(index)['key']),
    );
  }

  /** The collection's statistics (`collStats`); `scale` divides the sizes. */
  stats(options?: unknown): unknown {
    const scale = typeof options === 'number' ? options : optionsArgument(options)['scale'];
    return this.#database.runCommand({
      collStats: this.#name,
      ...(scale !== undefined && { scale }),
    });
  }

  #statistic(field: string): unknown {
    return andThen(this.stats(), (stats) => asObject(stats)[field]);
  }

  dataSize(): unknown {
    return this.#statistic('size');
  }

  storageSize(): unknown {
    return this.#statistic('storageSize');
  }

  totalIndexSize(): unknown {
    return this.#statistic('totalIndexSize');
  }

  totalSize(): unknown {
    return andThen(this.stats(), (stats) => {
      const { storageSize, totalIndexSize } = asObject(stats);
      return Number(storageSize ?? 0) + Number(totalIndexSize ?? 0);
    });
  }

  /** The collection's `listCollections` entry, or null when it does not exist. */
  exists(): unknown {
    return andThen(
      this.#database.getCollectionInfos({ name: this.#name }),
      (infos) => (Array.isArray(infos) ? (infos[0] ?? null) : null) as unknown,
    );
  }

  isCapped(): unknown {
    return andThen(this.exists(), (info) => asObject(asObject(info)['options'])['capped'] === true);
  }

  [SHELL_TEXT](): string {
    return this.getFullName();
  }
}

export class Database {
  readonly #name: string;
  readonly #collections = new Map<string, Collection>();

  constructor(name: string) {
    this.#name = checkDatabaseName(name);
  }

  getName(): string {
    return this.#name;
  }

  toString(): string {
    return this.#name;
  }

  getCollection(name: unknown): Collection {
    const checked = checkCollectionName(name);
    let collection = this.#collections.get(checked);
    if (!collection) {
      const plain = new Collection(databaseNamed(this.#name), checked);
      collection = namesCollections(plain, (sub) => plain.getCollection(sub));
      this.#collections.set(checked, collection);
    }
    return collection;
  }

  getSiblingDB(name: unknown): Database {
    return databaseNamed(checkDatabaseName(name));
  }

  /** The collection and view names, sorted. */
  getCollectionNames(): unknown {
    return andThen(
      call({
        op: 'listCollections',
        database: this.#name,
        filter: argument('filter', {}),
        nameOnly: true,
      }),
      (infos) =>
        (Array.isArray(infos) ? infos : [])
          .map((info) => asObject(info)['name'])
          .filter((name): name is string => typeof name === 'string')
          .sort(),
    );
  }

  getCollectionInfos(filter: unknown = {}, options?: unknown): unknown {
    const nameOnly = optionsArgument(options)['nameOnly'] === true;
    return call({
      op: 'listCollections',
      database: this.#name,
      filter: argument('filter', filter),
      nameOnly,
    });
  }

  /** Runs a command; main runs only the commands it lists, checking every field. */
  runCommand(command: unknown): unknown {
    const document = typeof command === 'string' ? { [command]: 1 } : command;
    if (typeof document !== 'object' || document === null || Array.isArray(document)) {
      throw new TypeError('runCommand() takes a command document or a command name.');
    }
    return call({ op: 'runCommand', database: this.#name, command: argument('command', document) });
  }

  adminCommand(command: unknown): unknown {
    return databaseNamed('admin').runCommand(command);
  }

  stats(options?: unknown): unknown {
    const scale = typeof options === 'number' ? options : optionsArgument(options)['scale'];
    return this.runCommand({ dbStats: 1, ...(scale !== undefined && { scale }) });
  }

  version(): unknown {
    return andThen(this.runCommand({ buildInfo: 1 }), (info) => asObject(info)['version']);
  }

  serverBuildInfo(): unknown {
    return this.runCommand({ buildInfo: 1 });
  }

  serverStatus(options?: unknown): unknown {
    return this.runCommand({ serverStatus: 1, ...optionsArgument(options) });
  }

  hostInfo(): unknown {
    return this.runCommand({ hostInfo: 1 });
  }

  hello(): unknown {
    return this.runCommand({ hello: 1 });
  }

  isMaster(): unknown {
    return this.hello();
  }

  /** `db.aggregate`: a pipeline on the database itself, such as `$currentOp`. */
  aggregate(pipeline: unknown = [], options?: unknown): Cursor {
    if (!Array.isArray(pipeline)) throw new TypeError('aggregate() takes an array of stages.');
    return new Cursor({
      op: 'aggregate',
      database: this.#name,
      collection: null,
      pipeline,
      options: optionsArgument(options),
    });
  }

  [SHELL_TEXT](): string {
    return this.#name;
  }
}

const databases = new Map<string, Database>();

/** The one `db` object for a database name, as user code sees it: `db.orders` names a collection. */
export function databaseNamed(name: string): Database {
  let database = databases.get(name);
  if (!database) {
    const plain = new Database(name);
    database = namesCollections(plain, (collection) => plain.getCollection(collection));
    databases.set(name, database);
  }
  return database;
}
