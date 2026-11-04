// SPDX-License-Identifier: GPL-3.0-or-later

import { SHELL_TEXT } from './shell-text';

/*
 * `help`, `db.help()`, `db.coll.help()`, `cursor.help()`, `rs.help()`,
 * `sh.help()` and `<method>.help()`. The text is Burrowly's own, one entry
 * per method of each object; a unit test checks the entries against the
 * methods the objects have, both ways.
 */

export interface HelpEntry {
  usage: string;
  summary: string;
}

interface HelpTopic {
  title: string;
  entries: Readonly<Record<string, HelpEntry>>;
}

const entry = (usage: string, summary: string): HelpEntry => ({ usage, summary });

const NOT_RUN = 'Changes the deployment: Burrowly’s shell does not run it.';

const COLLECTION_WRITES: Record<string, HelpEntry> = {
  insertOne: entry('insertOne(document, options?)', 'Inserts one document.'),
  insertMany: entry(
    'insertMany([documents], options?)',
    'Inserts several documents, in order unless ordered is false.',
  ),
  updateOne: entry(
    'updateOne(filter, update, options?)',
    'Updates the first document the filter selects.',
  ),
  updateMany: entry(
    'updateMany(filter, update, options?)',
    'Updates every document the filter selects; all of them asks first.',
  ),
  replaceOne: entry(
    'replaceOne(filter, replacement, options?)',
    'Replaces the first document the filter selects.',
  ),
  deleteOne: entry('deleteOne(filter, options?)', 'Deletes the first document the filter selects.'),
  deleteMany: entry(
    'deleteMany(filter, options?)',
    'Deletes every document the filter selects; all of them asks first.',
  ),
  findOneAndUpdate: entry(
    'findOneAndUpdate(filter, update, options?)',
    'Updates one document and returns it, before or after.',
  ),
  findOneAndReplace: entry(
    'findOneAndReplace(filter, replacement, options?)',
    'Replaces one document and returns it, before or after.',
  ),
  findOneAndDelete: entry(
    'findOneAndDelete(filter, options?)',
    'Deletes one document and returns it.',
  ),
  bulkWrite: entry(
    'bulkWrite([operations], options?)',
    'Runs inserts, updates, replaces and deletes as one request.',
  ),
  insert: entry('insert(document or [documents])', 'Old form of insertOne and insertMany.'),
  update: entry(
    'update(filter, update, options?)',
    'Old form of updateOne, or updateMany with multi: true.',
  ),
  remove: entry('remove(filter, justOne?)', 'Old form of deleteMany, or deleteOne with justOne.'),
  save: entry('save(document)', 'Old form: replaces the document with its _id, or inserts it.'),
  findAndModify: entry(
    'findAndModify({ query, update or remove, … })',
    'Old form of the findOneAnd… methods.',
  ),
  createIndex: entry('createIndex(keys, options?)', 'Builds one index.'),
  createIndexes: entry('createIndexes([keys], options?)', 'Builds several indexes.'),
  dropIndex: entry(
    'dropIndex(name or keys)',
    'Drops one index; "*" drops all of them, asking first.',
  ),
  dropIndexes: entry(
    'dropIndexes(names?)',
    'Drops the indexes named, or all but _id, asking first.',
  ),
  hideIndex: entry(
    'hideIndex(name or keys)',
    'Hides an index from the query planner, keeping it up to date.',
  ),
  unhideIndex: entry(
    'unhideIndex(name or keys)',
    'Lets the query planner use a hidden index again.',
  ),
  createSearchIndex: entry(
    'createSearchIndex(name?, definition)',
    'Creates an Atlas Search index.',
  ),
  updateSearchIndex: entry('updateSearchIndex(name, definition)', 'Changes an Atlas Search index.'),
  dropSearchIndex: entry('dropSearchIndex(name)', 'Drops an Atlas Search index.'),
  renameCollection: entry(
    'renameCollection(newName, dropTarget?)',
    'Renames the collection; over an existing one asks first.',
  ),
  validate: entry('validate(options?)', 'Checks the collection’s data and indexes.'),
  drop: entry('drop()', 'Drops the collection, after you type its name.'),
};

/** The sharding helpers that would change the deployment, with how each is called. */
const SH_CHANGES: ReadonlyArray<readonly [string, string]> = [
  ['enableSharding', 'enableSharding(database)'],
  ['shardCollection', 'shardCollection(namespace, key)'],
  ['reshardCollection', 'reshardCollection(namespace, key)'],
  ['addShard', 'addShard(host)'],
  ['removeShard', 'removeShard(shard)'],
  ['moveChunk', 'moveChunk(namespace, query, shard)'],
  ['moveRange', 'moveRange(namespace, shard, min?, max?)'],
  ['splitAt', 'splitAt(namespace, query)'],
  ['splitFind', 'splitFind(namespace, query)'],
  ['addShardTag', 'addShardTag(shard, tag)'],
  ['removeShardTag', 'removeShardTag(shard, tag)'],
  ['addShardToZone', 'addShardToZone(shard, zone)'],
  ['removeShardFromZone', 'removeShardFromZone(shard, zone)'],
  ['addTagRange', 'addTagRange(namespace, min, max, tag)'],
  ['removeTagRange', 'removeTagRange(namespace, min, max)'],
  ['updateZoneKeyRange', 'updateZoneKeyRange(namespace, min, max, zone)'],
  ['removeRangeFromZone', 'removeRangeFromZone(namespace, min, max)'],
  ['startBalancer', 'startBalancer()'],
  ['stopBalancer', 'stopBalancer()'],
  ['setBalancerState', 'setBalancerState(on)'],
  ['enableBalancing', 'enableBalancing(namespace)'],
  ['disableBalancing', 'disableBalancing(namespace)'],
  ['enableAutoSplit', 'enableAutoSplit()'],
  ['disableAutoSplit', 'disableAutoSplit()'],
];

const TOPICS = {
  shell: {
    title: 'The shell',
    entries: {
      use: entry('use <database>', 'Switches the shell to a database.'),
      showDbs: entry('show dbs', 'Lists the databases and their sizes.'),
      showCollections: entry(
        'show collections',
        'Lists the collections and views of the database.',
      ),
      showUsers: entry('show users', 'Lists the database’s users, without credentials.'),
      showRoles: entry('show roles', 'Lists the database’s roles.'),
      showProfile: entry('show profile', 'The latest operations the profiler kept.'),
      it: entry('it', 'The next 20 documents of the last cursor shown.'),
      db: entry('db', 'The current database; db.<collection> names a collection.'),
      print: entry('print(…), printjson(value)', 'Prints values to the output.'),
      passwordPrompt: entry(
        'passwordPrompt()',
        'Asks for a password in a window of its own, for pwd; the shell never sees it.',
      ),
      cls: entry('cls', 'Clears the output.'),
      dbHelp: entry('db.help()', 'Database methods.'),
      collectionHelp: entry('db.<collection>.help()', 'Collection methods.'),
      cursorHelp: entry('db.<collection>.find().help()', 'Cursor methods.'),
      rsHelp: entry('rs.help(), sh.help()', 'Replica set and sharding helpers.'),
      sessionHelp: entry(
        'db.getMongo().startSession()',
        'A session, for transactions (replica sets).',
      ),
      methodHelp: entry('<method>.help()', 'Help on one method, such as db.orders.find.help().'),
      types: entry(
        'ObjectId(), ISODate(), NumberInt(), NumberLong(), NumberDecimal(), UUID(), BinData(), Timestamp()',
        'BSON values, typed as the server stores them.',
      ),
      stop: entry('Stop', 'Ends the running input and what it runs on the server; variables stay.'),
    },
  },
  database: {
    title: 'Database methods (db.…)',
    entries: {
      getName: entry('getName()', 'The database’s name.'),
      toString: entry('toString()', 'The database’s name.'),
      getCollection: entry(
        'getCollection(name)',
        'A collection, for names db.<name> cannot write.',
      ),
      getSiblingDB: entry('getSiblingDB(name)', 'Another database on the same connection.'),
      getCollectionNames: entry('getCollectionNames()', 'The collection and view names, sorted.'),
      getCollectionInfos: entry(
        'getCollectionInfos(filter?, options?)',
        'Each collection’s listCollections entry.',
      ),
      runCommand: entry(
        'runCommand(command)',
        'Runs a command Burrowly lists, checking every field.',
      ),
      adminCommand: entry('adminCommand(command)', 'runCommand on the admin database.'),
      stats: entry('stats(scale?)', 'The database’s statistics (dbStats).'),
      version: entry('version()', 'The server’s version.'),
      serverBuildInfo: entry('serverBuildInfo()', 'How the server was built (buildInfo).'),
      serverStatus: entry('serverStatus(options?)', 'The server’s status.'),
      hostInfo: entry('hostInfo()', 'The machine the server runs on.'),
      hello: entry('hello()', 'The server’s role and the deployment it belongs to.'),
      isMaster: entry('isMaster()', 'Old name of hello().'),
      serverCmdLineOpts: entry('serverCmdLineOpts()', 'The options the server started with.'),
      listCommands: entry('listCommands()', 'The commands the server knows.'),
      currentOp: entry(
        'currentOp(filter or true?)',
        'Operations running now; true includes idle ones.',
      ),
      getProfilingStatus: entry('getProfilingStatus()', 'The profiler’s level and settings.'),
      getProfilingLevel: entry('getProfilingLevel()', 'The profiler’s level.'),
      getUsers: entry('getUsers(options?)', 'The database’s users, without credentials.'),
      getUser: entry('getUser(name, options?)', 'One user, without credentials.'),
      getRoles: entry('getRoles(options?)', 'The database’s roles.'),
      getRole: entry('getRole(name, options?)', 'One role.'),
      createUser: entry(
        'createUser({ user, pwd, roles }, writeConcern?)',
        'Creates a user; pwd comes from passwordPrompt().',
      ),
      updateUser: entry(
        'updateUser(name, changes, writeConcern?)',
        'Changes a user; replacing its roles asks first.',
      ),
      changeUserPassword: entry(
        'changeUserPassword(name, passwordPrompt(), writeConcern?)',
        'Sets a user’s password.',
      ),
      dropUser: entry('dropUser(name, writeConcern?)', 'Drops a user, after you type its name.'),
      grantRolesToUser: entry(
        'grantRolesToUser(name, [roles], writeConcern?)',
        'Gives a user more roles.',
      ),
      revokeRolesFromUser: entry(
        'revokeRolesFromUser(name, [roles], writeConcern?)',
        'Takes roles from a user, after asking.',
      ),
      createRole: entry(
        'createRole({ role, privileges, roles }, writeConcern?)',
        'Creates a role.',
      ),
      updateRole: entry(
        'updateRole(name, changes, writeConcern?)',
        'Changes a role; replacing what it grants asks first.',
      ),
      dropRole: entry('dropRole(name, writeConcern?)', 'Drops a role, after you type its name.'),
      grantPrivilegesToRole: entry(
        'grantPrivilegesToRole(name, [privileges], writeConcern?)',
        'Gives a role more privileges.',
      ),
      revokePrivilegesFromRole: entry(
        'revokePrivilegesFromRole(name, [privileges], writeConcern?)',
        'Takes privileges from a role, after asking.',
      ),
      grantRolesToRole: entry(
        'grantRolesToRole(name, [roles], writeConcern?)',
        'Makes a role inherit more roles.',
      ),
      revokeRolesFromRole: entry(
        'revokeRolesFromRole(name, [roles], writeConcern?)',
        'Takes inherited roles from a role, after asking.',
      ),
      aggregate: entry(
        'aggregate([stages], options?)',
        'A pipeline on the database itself, such as $currentOp.',
      ),
      watch: entry(
        'watch([stages]?, options?)',
        'A change stream of the whole database (replica sets).',
      ),
      getMongo: entry('getMongo()', 'The connection, for sessions.'),
      createCollection: entry(
        'createCollection(name, options?)',
        'Creates a collection: capped, time series, clustered, validated.',
      ),
      createView: entry('createView(name, source, [stages], options?)', 'Creates a view.'),
      setProfilingLevel: entry(
        'setProfilingLevel(level, options?)',
        'Sets the profiler’s level: 0, 1 or 2.',
      ),
      killOp: entry('killOp(opid)', 'Stops a running operation.'),
      dropDatabase: entry('dropDatabase()', 'Drops the database, after you type its name.'),
    },
  },
  collection: {
    title: 'Collection methods (db.<collection>.…)',
    entries: {
      getName: entry('getName()', 'The collection’s name.'),
      getFullName: entry('getFullName()', 'database.collection.'),
      getDB: entry('getDB()', 'The collection’s database.'),
      getCollection: entry('getCollection(name)', 'The collection <this>.<name>.'),
      find: entry(
        'find(filter?, projection?, options?)',
        'A cursor over the documents the filter selects.',
      ),
      findOne: entry(
        'findOne(filter?, projection?, options?)',
        'The first document the filter selects, or null.',
      ),
      aggregate: entry(
        'aggregate([stages], options?)',
        'A cursor over a pipeline’s results; $out and $merge write.',
      ),
      countDocuments: entry(
        'countDocuments(filter?, options?)',
        'Counts the documents the filter selects.',
      ),
      estimatedDocumentCount: entry(
        'estimatedDocumentCount(options?)',
        'The collection’s size from its metadata.',
      ),
      count: entry('count(filter?, options?)', 'Old form of the counts.'),
      distinct: entry('distinct(field, filter?, options?)', 'The distinct values of a field.'),
      getIndexes: entry('getIndexes()', 'The collection’s indexes.'),
      getIndexSpecs: entry('getIndexSpecs()', 'Same as getIndexes().'),
      getIndices: entry('getIndices()', 'Same as getIndexes().'),
      getIndexKeys: entry('getIndexKeys()', 'Each index’s keys.'),
      stats: entry('stats(scale?)', 'The collection’s statistics (collStats).'),
      dataSize: entry('dataSize()', 'The size of the documents.'),
      storageSize: entry('storageSize()', 'The space the documents use on disk.'),
      totalIndexSize: entry('totalIndexSize()', 'The size of the indexes.'),
      totalSize: entry('totalSize()', 'Documents and indexes on disk.'),
      latencyStats: entry('latencyStats(options?)', 'Read and write latencies.'),
      getSearchIndexes: entry('getSearchIndexes(name?)', 'Atlas Search indexes.'),
      getShardDistribution: entry(
        'getShardDistribution()',
        'How a sharded collection spreads over its shards.',
      ),
      exists: entry('exists()', 'The collection’s listCollections entry, or null.'),
      isCapped: entry('isCapped()', 'Whether the collection is capped.'),
      explain: entry(
        'explain(verbosity?)',
        'Its reads, explained: explain().find(…), .aggregate(…), .count(…), .distinct(…).',
      ),
      initializeOrderedBulkOp: entry(
        'initializeOrderedBulkOp()',
        'Collects writes, sent as one bulkWrite that stops at the first error.',
      ),
      initializeUnorderedBulkOp: entry(
        'initializeUnorderedBulkOp()',
        'Collects writes, sent as one bulkWrite that goes on past errors.',
      ),
      watch: entry(
        'watch([stages]?, options?)',
        'A change stream of the collection (replica sets).',
      ),
      ...COLLECTION_WRITES,
    },
  },
  cursor: {
    title: 'Cursor methods (find(…) and aggregate(…))',
    entries: {
      sort: entry('sort(keys)', 'The order of the documents.'),
      projection: entry('projection(fields)', 'The fields returned.'),
      project: entry('project(fields)', 'Same as projection().'),
      skip: entry('skip(n)', 'Skips the first n documents.'),
      limit: entry('limit(n)', 'Returns at most n documents.'),
      batchSize: entry('batchSize(n)', 'Documents per batch from the server.'),
      hint: entry('hint(index)', 'The index the server uses.'),
      collation: entry('collation(collation)', 'How strings compare.'),
      comment: entry(
        'comment(text)',
        'Ignored: the shell names each operation itself, so Stop can find it.',
      ),
      maxTimeMS: entry('maxTimeMS(ms)', 'A lower server time limit than the shell’s 30 s.'),
      min: entry('min(bound)', 'The lowest index key, with hint().'),
      max: entry('max(bound)', 'The highest index key, with hint().'),
      returnKey: entry('returnKey(on?)', 'Returns the index keys, not the documents.'),
      showRecordId: entry('showRecordId(on?)', 'Adds each document’s record id.'),
      allowDiskUse: entry('allowDiskUse(on?)', 'Lets a large sort use disk.'),
      readConcern: entry('readConcern(level)', 'The read concern.'),
      explain: entry(
        'explain(verbosity?)',
        'What the server does to run it: queryPlanner, executionStats or allPlansExecution.',
      ),
      pretty: entry('pretty()', 'Documents are shown pretty already.'),
      map: entry('map(fn)', 'Changes each document as it is read.'),
      hasNext: entry('hasNext()', 'Whether there is another document.'),
      next: entry('next()', 'The next document.'),
      tryNext: entry('tryNext()', 'The next document, or null.'),
      toArray: entry('toArray()', 'All the documents left, as an array.'),
      forEach: entry('forEach(fn)', 'Calls fn with each document; returning false stops.'),
      itcount: entry('itcount()', 'Counts the documents left, reading them.'),
      count: entry('count(applySkipLimit?)', 'Counts what the find selects.'),
      size: entry('size()', 'count() within skip and limit.'),
      close: entry('close()', 'Closes the cursor on the server.'),
      isClosed: entry('isClosed()', 'Whether the cursor is closed.'),
      isExhausted: entry('isExhausted()', 'Whether every document has been read.'),
      objsLeftInBatch: entry('objsLeftInBatch()', 'Documents read but not yet returned.'),
    },
  },
  bulk: {
    title: 'Bulk operations (initializeOrderedBulkOp())',
    entries: {
      insert: entry('insert(document)', 'Adds an insert.'),
      find: entry('find(filter)', 'The documents the next update, replace or delete applies to.'),
      execute: entry('execute()', 'Sends the writes as one bulkWrite.'),
      getOperations: entry('getOperations()', 'The writes collected so far.'),
      toJSON: entry('toJSON()', 'Whether it is ordered, and how many writes it has.'),
    },
  },
  bulkFind: {
    title: 'Bulk find (bulk.find(filter).…)',
    entries: {
      upsert: entry('upsert()', 'Inserts when nothing matches.'),
      collation: entry('collation(collation)', 'How strings compare.'),
      hint: entry('hint(index)', 'The index the server uses.'),
      arrayFilters: entry('arrayFilters([filters])', 'Which array elements an update changes.'),
      updateOne: entry('updateOne(update)', 'Updates the first document selected.'),
      update: entry('update(update)', 'Updates every document selected.'),
      replaceOne: entry('replaceOne(replacement)', 'Replaces the first document selected.'),
      deleteOne: entry('deleteOne()', 'Deletes the first document selected.'),
      delete: entry('delete()', 'Deletes every document selected.'),
      removeOne: entry('removeOne()', 'Same as deleteOne().'),
      remove: entry('remove()', 'Same as delete().'),
    },
  },
  explainable: {
    title: 'Explain (db.<collection>.explain(verbosity).…)',
    entries: {
      getVerbosity: entry('getVerbosity()', 'The verbosity plans are explained with.'),
      setVerbosity: entry('setVerbosity(verbosity)', 'Changes the verbosity.'),
      find: entry('find(filter?, projection?, options?)', 'A cursor whose plan is shown.'),
      aggregate: entry('aggregate([stages], options?)', 'A pipeline’s plan.'),
      count: entry('count(filter?, options?)', 'A count’s plan.'),
      distinct: entry('distinct(field, filter?, options?)', 'A distinct’s plan.'),
    },
  },
  changeStream: {
    title: 'Change streams (watch(…))',
    entries: {
      hasNext: entry('hasNext()', 'Waits for an event; false once the stream ended.'),
      next: entry('next()', 'Waits for the next event; Stop ends the wait.'),
      tryNext: entry('tryNext()', 'The next event, or null when none has arrived yet.'),
      forEach: entry(
        'forEach(fn)',
        'Calls fn with each event as it arrives; returning false stops.',
      ),
      getResumeToken: entry('getResumeToken()', 'The last event’s _id, for resumeAfter.'),
      isClosed: entry('isClosed()', 'Whether the stream is closed.'),
      isExhausted: entry('isExhausted()', 'Closed, with no event left to read.'),
      close: entry('close()', 'Closes the stream; it also closes when the input ends.'),
    },
  },
  mongo: {
    title: 'The connection (db.getMongo().…)',
    entries: {
      startSession: entry(
        'startSession(options?)',
        'A session, for transactions: { causalConsistency }.',
      ),
      getDB: entry('getDB(name)', 'A database on this connection.'),
      getDBNames: entry('getDBNames()', 'The names of the databases.'),
    },
  },
  session: {
    title: 'Sessions (db.getMongo().startSession().…)',
    entries: {
      getDatabase: entry(
        'getDatabase(name)',
        'A database whose reads and writes run in this session.',
      ),
      startTransaction: entry(
        'startTransaction(options?)',
        'Starts a transaction: { readConcern, writeConcern, maxCommitTimeMS }.',
      ),
      commitTransaction: entry('commitTransaction()', 'Commits the transaction.'),
      abortTransaction: entry(
        'abortTransaction()',
        'Aborts the transaction: none of its writes stay.',
      ),
      withTransaction: entry(
        'withTransaction(fn, options?)',
        'Starts a transaction, runs fn(session) and commits; aborts if fn throws. No retries.',
      ),
      endSession: entry('endSession()', 'Ends the session; an open transaction is aborted.'),
      hasEnded: entry('hasEnded()', 'Whether the session has ended.'),
    },
  },
  rs: {
    title: 'Replica set helpers (rs.…)',
    entries: {
      status: entry('status()', 'The replica set’s members and their state.'),
      conf: entry('conf()', 'The replica set’s configuration.'),
      config: entry('config()', 'Same as conf().'),
      hello: entry('hello()', 'The member’s role.'),
      isMaster: entry('isMaster()', 'Old name of hello().'),
      printReplicationInfo: entry(
        'printReplicationInfo()',
        'The oplog’s size and the time it spans.',
      ),
      printSecondaryReplicationInfo: entry(
        'printSecondaryReplicationInfo()',
        'How far each secondary is behind.',
      ),
      initiate: entry('initiate(config?)', NOT_RUN),
      add: entry('add(host)', NOT_RUN),
      addArb: entry('addArb(host)', NOT_RUN),
      remove: entry('remove(host)', NOT_RUN),
      reconfig: entry('reconfig(config)', NOT_RUN),
      reconfigForPSASet: entry('reconfigForPSASet(index, config)', NOT_RUN),
      stepDown: entry('stepDown(seconds?)', NOT_RUN),
      freeze: entry('freeze(seconds)', NOT_RUN),
      syncFrom: entry('syncFrom(host)', NOT_RUN),
    },
  },
  sh: {
    title: 'Sharding helpers (sh.…)',
    entries: {
      status: entry(
        'status()',
        'The shards, the balancer, and the sharded databases and collections.',
      ),
      getBalancerState: entry('getBalancerState()', 'Whether the balancer is on.'),
      isBalancerRunning: entry('isBalancerRunning()', 'Whether the balancer is moving data now.'),
      getShardMap: entry('getShardMap()', 'The shards and their hosts.'),
      listShards: entry('listShards()', 'The shards.'),
      ...Object.fromEntries(
        SH_CHANGES.map(([name, usage]): [string, HelpEntry] => [name, entry(usage, NOT_RUN)]),
      ),
    },
  },
} satisfies Record<string, HelpTopic>;

export type HelpTopicName = keyof typeof TOPICS;

/** The entries of a topic, for tests. */
export function helpEntries(topic: HelpTopicName): Readonly<Record<string, HelpEntry>> {
  return TOPICS[topic].entries;
}

/** Help shown as text: a title, then one line per entry. */
export class HelpText {
  readonly #title: string;
  readonly #entries: HelpEntry[];

  constructor(title: string, entries: HelpEntry[]) {
    this.#title = title;
    this.#entries = entries;
  }

  [SHELL_TEXT](): string {
    const width = Math.min(48, Math.max(0, ...this.#entries.map(({ usage }) => usage.length)));
    const lines = this.#entries.map(({ usage, summary }) =>
      usage.length > width
        ? `  ${usage}\n  ${' '.repeat(width)}  ${summary}`
        : `  ${usage.padEnd(width)}  ${summary}`,
    );
    return [this.#title, ...lines].join('\n');
  }

  toString(): string {
    return this[SHELL_TEXT]();
  }
}

export function topicHelp(topic: HelpTopicName): HelpText {
  const { title, entries } = TOPICS[topic];
  return new HelpText(title, Object.values(entries));
}

export function methodHelp(topic: HelpTopicName, name: string): HelpText {
  const { title, entries } = TOPICS[topic];
  const found: HelpEntry | undefined = (entries as Record<string, HelpEntry>)[name];
  return new HelpText(title, found ? [found] : []);
}

/** Gives a function `.help()`, for one method's help. */
export function giveHelp(fn: unknown, topic: HelpTopicName, name: string): void {
  if (typeof fn !== 'function' || Object.hasOwn(fn, 'help')) return;
  Object.defineProperty(fn, 'help', { value: () => methodHelp(topic, name) });
}

/** Adds `help()` to a class, and `.help()` to each of its methods with an entry. */
export function attachHelp(type: { prototype: object }, topic: HelpTopicName): void {
  for (const name of Object.keys(TOPICS[topic].entries)) {
    giveHelp(Object.getOwnPropertyDescriptor(type.prototype, name)?.value, topic, name);
  }
  Object.defineProperty(type.prototype, 'help', {
    value: () => topicHelp(topic),
    writable: true,
    configurable: true,
  });
}
