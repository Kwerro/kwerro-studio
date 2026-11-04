// SPDX-License-Identifier: GPL-3.0-or-later

import { andThen, argument, drive, requestFlow } from './call';
import { Bulk, type BulkTarget } from './bulk';
import { commandWithPassword } from './password';
import { Cursor } from './cursor';
import { Explainable } from './explain';
import { ChangeStream } from './watch';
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
  // Where users signed in by Kerberos, LDAP or x.509 are kept.
  if (name === '$external') return name;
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

/** A database's session, for each call it makes: `{ session }`, or nothing outside one. */
export const IN_SESSION = Symbol('inSession');

/** `db.getMongo()`: set by the prelude, which defines the connection object. */
let mongo: () => unknown = () => {
  throw new Error('This shell has no connection object.');
};

export function setMongo(get: () => unknown): void {
  mongo = get;
}

/** Collection methods that write; main runs each through its write checks. */
const COLLECTION_WRITES = [
  'insertOne',
  'insertMany',
  'updateOne',
  'updateMany',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'findOneAndDelete',
  'bulkWrite',
  'insert',
  'update',
  'remove',
  'save',
  'findAndModify',
  'createIndex',
  'createIndexes',
  'dropIndex',
  'dropIndexes',
  'hideIndex',
  'unhideIndex',
  'createSearchIndex',
  'updateSearchIndex',
  'dropSearchIndex',
  'renameCollection',
  'validate',
  'drop',
] as const;
const DATABASE_WRITES = [
  'createCollection',
  'createView',
  'setProfilingLevel',
  'killOp',
  'dropDatabase',
] as const;

/** A write's arguments for main: trailing ones left out are not sent. */
function writeArguments(method: string, args: unknown[]): string[] {
  const given = [...args];
  while (given.length > 0 && given.at(-1) === undefined) given.pop();
  if (given.length > 4) throw new TypeError(`${method}() takes at most 4 arguments.`);
  return given.map((value, index) => argument(`argument ${index + 1} of ${method}()`, value));
}

/** Adds a write method to a class: it sends its arguments to main, which checks and runs them. */
function defineWrites(
  type: { prototype: object },
  methods: readonly string[],
  target: (self: never) => { database: string; collection: string | null },
): void {
  for (const method of methods) {
    Object.defineProperty(type.prototype, method, {
      value(this: never, ...args: unknown[]): unknown {
        return call({ op: 'write', ...target(this), method, args: writeArguments(method, args) });
      },
      writable: true,
      configurable: true,
    });
  }
}

const asObject = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

/** `watch(pipeline?, options?)`: a change stream main checks and opens on the first read. */
function changeStream(
  database: string,
  collection: string | null,
  pipeline: unknown,
  options: unknown,
): ChangeStream {
  const stages = pipeline === undefined || pipeline === null ? [] : pipeline;
  if (!Array.isArray(stages)) throw new TypeError('watch() takes an array of stages.');
  return new ChangeStream({
    database,
    collection,
    pipeline: stages,
    options: optionsArgument(options),
  });
}

/** Options given as a plain object, or none. */
/** A user's or role's name, for the method that takes it. */
function nameArgument(name: unknown, method: string, of: 'user' | 'role'): string {
  if (typeof name !== 'string' || name === '') {
    throw new TypeError(`${method}() takes the ${of}’s name.`);
  }
  return name;
}

/** A user or role document, split into its name and the command's other fields. */
function namedDocument(
  value: unknown,
  method: string,
  of: 'user' | 'role',
): { name: string; fields: Record<string, unknown> } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${method}() takes a document with the ${of}’s name, as { ${of}: … }.`);
  }
  const { [of]: name, ...fields } = value as Record<string, unknown>;
  return { name: nameArgument(name, method, of), fields };
}

function listArgument(value: unknown, method: string, of: 'roles' | 'privileges'): unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${method}() takes a list of ${of}.`);
  return value as unknown[];
}

const writeConcern = (value: unknown): Record<string, unknown> =>
  value === undefined ? {} : { writeConcern: value };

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
      if (typeof value !== 'function') return value;
      const bound = (value as () => unknown).bind(object);
      // Binding drops `.help()`, which `db.orders.find.help()` reads.
      const help = (value as { help?: unknown }).help;
      if (help !== undefined) Object.defineProperty(bound, 'help', { value: help });
      return bound;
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
    return {
      database: this.#database.getName(),
      collection: this.#name,
      ...this.#database[IN_SESSION],
    };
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

  /** Read latencies from `$collStats`, as a cursor. */
  latencyStats(options?: unknown): Cursor {
    const histograms = optionsArgument(options)['histograms'] === true;
    return this.aggregate([{ $collStats: { latencyStats: { histograms } } }]);
  }

  /** Atlas Search indexes (Atlas, or MongoDB 8 with mongot); the server refuses elsewhere. */
  getSearchIndexes(name?: unknown): unknown {
    const stage = typeof name === 'string' ? { name } : {};
    return this.aggregate([{ $listSearchIndexes: stage }]).toArray();
  }

  /**
   * How a sharded collection's data spreads over its shards: per shard, its
   * data, documents and share of each; then the totals.
   */
  getShardDistribution(): unknown {
    return andThen(this.aggregate([{ $collStats: { storageStats: {} } }]).toArray(), (entries) => {
      const list = (Array.isArray(entries) ? entries : []).map(asObject);
      if (!list.some((entry) => entry['shard'])) throw new Error('This collection is not sharded.');
      const rows = list.map((entry) => {
        const storage = asObject(entry['storageStats']);
        return {
          shard: String(entry['shard']),
          data: Number(storage['size'] ?? 0),
          docs: Number(storage['count'] ?? 0),
        };
      });
      const data = rows.reduce((sum, row) => sum + row.data, 0);
      const docs = rows.reduce((sum, row) => sum + row.docs, 0);
      const share = (part: number, whole: number) =>
        whole === 0 ? 0 : Math.round((part / whole) * 10_000) / 100;
      return [
        ...rows.map((row) => ({
          ...row,
          estimatedDataPercent: share(row.data, data),
          estimatedDocsPercent: share(row.docs, docs),
        })),
        { shard: '(total)', data, docs, shards: rows.length },
      ];
    });
  }

  /** Writes collected, then sent as one `bulkWrite` that stops at the first error. */
  initializeOrderedBulkOp(): Bulk {
    return new Bulk(this.#bulkTarget, true);
  }

  /** Writes collected, then sent as one `bulkWrite` that goes on past errors. */
  initializeUnorderedBulkOp(): Bulk {
    return new Bulk(this.#bulkTarget, false);
  }

  /** `bulkWrite` is one of the write methods defined below the class. */
  get #bulkTarget(): BulkTarget {
    return this as unknown as BulkTarget;
  }

  /** A change stream of this collection's changes (replica sets and sharded clusters). */
  watch(pipeline?: unknown, options?: unknown): ChangeStream {
    return changeStream(this.#database.getName(), this.#name, pipeline, options);
  }

  /** This collection's reads, explained rather than run. */
  explain(verbosity?: unknown): Explainable {
    return new Explainable(this, verbosity);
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
  /** The session its calls run in, from `session.getDatabase(name)`. */
  readonly #session: string | undefined;
  readonly #collections = new Map<string, Collection>();

  constructor(name: string, session?: string) {
    this.#name = checkDatabaseName(name);
    this.#session = session;
  }

  get [IN_SESSION](): { session?: string } {
    return this.#session === undefined ? {} : { session: this.#session };
  }

  /** The connection: `db.getMongo().startSession()`. */
  getMongo(): unknown {
    return mongo();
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
      const plain = new Collection(databaseFor(this.#name, this.#session), checked);
      collection = namesCollections(plain, (sub) => plain.getCollection(sub));
      this.#collections.set(checked, collection);
    }
    return collection;
  }

  /** Another database, in the same session if this one is in one. */
  getSiblingDB(name: unknown): Database {
    return databaseFor(checkDatabaseName(name), this.#session);
  }

  /** The collection and view names, sorted. */
  getCollectionNames(): unknown {
    return andThen(
      call({
        op: 'listCollections',
        database: this.#name,
        ...this[IN_SESSION],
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
      ...this[IN_SESSION],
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
    return call({
      op: 'runCommand',
      database: this.#name,
      ...this[IN_SESSION],
      command: argument('command', commandWithPassword(document)),
    });
  }

  adminCommand(command: unknown): unknown {
    return databaseFor('admin', this.#session).runCommand(command);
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

  serverCmdLineOpts(): unknown {
    return this.adminCommand({ getCmdLineOpts: 1 });
  }

  listCommands(): unknown {
    return this.runCommand({ listCommands: 1 });
  }

  /** Operations running on the server; `true` includes idle ones, a document filters them. */
  currentOp(filter?: unknown): unknown {
    const fields =
      filter === true
        ? { $all: true }
        : typeof filter === 'object' && filter !== null
          ? (filter as Record<string, unknown>)
          : {};
    return this.adminCommand({ currentOp: 1, ...fields });
  }

  /** The profiler's level and settings, read with `{ profile: -1 }`, which changes nothing. */
  getProfilingStatus(): unknown {
    return andThen(this.runCommand({ profile: -1 }), (reply) => {
      const status = { ...asObject(reply) };
      delete status['ok'];
      return status;
    });
  }

  getProfilingLevel(): unknown {
    return andThen(this.getProfilingStatus(), (status) => asObject(status)['was']);
  }

  createUser(user: unknown, concern?: unknown): unknown {
    const { name, fields } = namedDocument(user, 'createUser', 'user');
    return this.runCommand({ createUser: name, ...fields, ...writeConcern(concern) });
  }

  updateUser(name: unknown, update: unknown, concern?: unknown): unknown {
    return this.runCommand({
      updateUser: nameArgument(name, 'updateUser', 'user'),
      ...optionsArgument(update),
      ...writeConcern(concern),
    });
  }

  changeUserPassword(name: unknown, password: unknown, concern?: unknown): unknown {
    return this.runCommand({
      updateUser: nameArgument(name, 'changeUserPassword', 'user'),
      pwd: password,
      ...writeConcern(concern),
    });
  }

  dropUser(name: unknown, concern?: unknown): unknown {
    return this.runCommand({
      dropUser: nameArgument(name, 'dropUser', 'user'),
      ...writeConcern(concern),
    });
  }

  grantRolesToUser(name: unknown, roles: unknown, concern?: unknown): unknown {
    return this.runCommand({
      grantRolesToUser: nameArgument(name, 'grantRolesToUser', 'user'),
      roles: listArgument(roles, 'grantRolesToUser', 'roles'),
      ...writeConcern(concern),
    });
  }

  revokeRolesFromUser(name: unknown, roles: unknown, concern?: unknown): unknown {
    return this.runCommand({
      revokeRolesFromUser: nameArgument(name, 'revokeRolesFromUser', 'user'),
      roles: listArgument(roles, 'revokeRolesFromUser', 'roles'),
      ...writeConcern(concern),
    });
  }

  createRole(role: unknown, concern?: unknown): unknown {
    const { name, fields } = namedDocument(role, 'createRole', 'role');
    return this.runCommand({ createRole: name, ...fields, ...writeConcern(concern) });
  }

  updateRole(name: unknown, update: unknown, concern?: unknown): unknown {
    return this.runCommand({
      updateRole: nameArgument(name, 'updateRole', 'role'),
      ...optionsArgument(update),
      ...writeConcern(concern),
    });
  }

  dropRole(name: unknown, concern?: unknown): unknown {
    return this.runCommand({
      dropRole: nameArgument(name, 'dropRole', 'role'),
      ...writeConcern(concern),
    });
  }

  grantPrivilegesToRole(name: unknown, privileges: unknown, concern?: unknown): unknown {
    return this.runCommand({
      grantPrivilegesToRole: nameArgument(name, 'grantPrivilegesToRole', 'role'),
      privileges: listArgument(privileges, 'grantPrivilegesToRole', 'privileges'),
      ...writeConcern(concern),
    });
  }

  revokePrivilegesFromRole(name: unknown, privileges: unknown, concern?: unknown): unknown {
    return this.runCommand({
      revokePrivilegesFromRole: nameArgument(name, 'revokePrivilegesFromRole', 'role'),
      privileges: listArgument(privileges, 'revokePrivilegesFromRole', 'privileges'),
      ...writeConcern(concern),
    });
  }

  grantRolesToRole(name: unknown, roles: unknown, concern?: unknown): unknown {
    return this.runCommand({
      grantRolesToRole: nameArgument(name, 'grantRolesToRole', 'role'),
      roles: listArgument(roles, 'grantRolesToRole', 'roles'),
      ...writeConcern(concern),
    });
  }

  revokeRolesFromRole(name: unknown, roles: unknown, concern?: unknown): unknown {
    return this.runCommand({
      revokeRolesFromRole: nameArgument(name, 'revokeRolesFromRole', 'role'),
      roles: listArgument(roles, 'revokeRolesFromRole', 'roles'),
      ...writeConcern(concern),
    });
  }

  /** The database's users, without credentials (main takes them out). */
  getUsers(options?: unknown): unknown {
    return this.runCommand({ usersInfo: 1, ...optionsArgument(options) });
  }

  getUser(name: unknown, options?: unknown): unknown {
    if (typeof name !== 'string') throw new TypeError('getUser() takes the user’s name.');
    return andThen(
      this.runCommand({ usersInfo: { user: name, db: this.#name }, ...optionsArgument(options) }),
      (reply) => {
        const users = asObject(reply)['users'];
        return Array.isArray(users) ? ((users[0] as unknown) ?? null) : null;
      },
    );
  }

  getRoles(options?: unknown): unknown {
    return andThen(
      this.runCommand({ rolesInfo: 1, ...optionsArgument(options) }),
      (reply) => asObject(reply)['roles'] ?? [],
    );
  }

  getRole(name: unknown, options?: unknown): unknown {
    if (typeof name !== 'string') throw new TypeError('getRole() takes the role’s name.');
    return andThen(
      this.runCommand({ rolesInfo: { role: name, db: this.#name }, ...optionsArgument(options) }),
      (reply) => {
        const roles = asObject(reply)['roles'];
        return Array.isArray(roles) ? ((roles[0] as unknown) ?? null) : null;
      },
    );
  }

  /** A change stream of every collection in the database. */
  watch(pipeline?: unknown, options?: unknown): ChangeStream {
    return changeStream(this.#name, null, pipeline, options);
  }

  /** `db.aggregate`: a pipeline on the database itself, such as `$currentOp`. */
  aggregate(pipeline: unknown = [], options?: unknown): Cursor {
    if (!Array.isArray(pipeline)) throw new TypeError('aggregate() takes an array of stages.');
    return new Cursor({
      op: 'aggregate',
      database: this.#name,
      ...this[IN_SESSION],
      collection: null,
      pipeline,
      options: optionsArgument(options),
    });
  }

  [SHELL_TEXT](): string {
    return this.#name;
  }
}

// Writes are defined after the classes, from the lists above.
defineWrites(Collection, COLLECTION_WRITES, (collection: Collection) => ({
  database: collection.getDB().getName(),
  collection: collection.getName(),
  ...collection.getDB()[IN_SESSION],
}));
defineWrites(Database, DATABASE_WRITES, (database: Database) => ({
  database: database.getName(),
  collection: null,
  ...database[IN_SESSION],
}));

const databases = new Map<string, Database>();

/**
 * The one `db` object for a database name (in a session, or not), as user
 * code sees it: `db.orders` names a collection.
 */
export function databaseFor(name: string, session: string | undefined): Database {
  const key = `${session ?? ''}/${name}`;
  let database = databases.get(key);
  if (!database) {
    const plain = new Database(name, session);
    database = namesCollections(plain, (collection) => plain.getCollection(collection));
    databases.set(key, database);
  }
  return database;
}

export function databaseNamed(name: string): Database {
  return databaseFor(name, undefined);
}
