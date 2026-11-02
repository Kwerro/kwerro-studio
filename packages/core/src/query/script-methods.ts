// SPDX-License-Identifier: GPL-3.0-or-later

/*
 * Every method Script mode accepts, in one table that the parser,
 * autocomplete and hover help all read: where a method may be called (on a
 * collection, on `db`, or later in a chain), what each argument must be,
 * which options it takes and what may follow it. Main maps each operation
 * named here to one fixed function; nothing is looked up by name from the
 * user's text at run time.
 */

export const VERBOSITIES = ['queryPlanner', 'executionStats', 'allPlansExecution'] as const;
export type Verbosity = (typeof VERBOSITIES)[number];

export const READ_PREFERENCES = [
  'primary',
  'primaryPreferred',
  'secondary',
  'secondaryPreferred',
  'nearest',
] as const;
export const READ_CONCERNS = [
  'local',
  'available',
  'majority',
  'linearizable',
  'snapshot',
] as const;

/** What a value must be. */
export type ValueKind =
  | 'document'
  /** An aggregation pipeline: `[ { $stage: … }, … ]`. */
  | 'pipeline'
  | 'array'
  | 'string'
  /** A whole number of 0 or more. */
  | 'count'
  | 'boolean'
  /** A sort document: `{ field: 1 | -1 }`. */
  | 'sort'
  /** An index: its name, or its key pattern. */
  | 'hint'
  /** A command: its name, or the whole command document. */
  | 'command'
  /** `currentOp(true)` or a filter on the operations. */
  | 'documentOrBoolean'
  /** A level as text, or `{ level: … }`. */
  | 'readConcern'
  /** One of the three explain verbosities, or `true`/`false`. */
  | 'verbosity'
  | 'timestamp'
  /** An update: a document of update operators (`{ $set: … }`) or a pipeline. */
  | 'update'
  /** A whole document to store in place of one: no `$` operators at the top. */
  | 'replacement'
  /** A list of documents. */
  | 'documents'
  /** An update, or a whole document to store in its place, as the deprecated `update` takes. */
  | 'updateOrReplacement'
  /** One document or a list of them, as the deprecated `insert` takes. */
  | 'documentOrDocuments'
  /** A list of `{ insertOne: … }`, `{ updateMany: … }` and like operations. */
  | 'bulkOperations'
  /** An index name, a list of names, or `"*"` for every index but `_id`. */
  | 'indexNames'
  /** Text or a document, such as a search index's name or its whole description. */
  | 'nameOrDocument'
  /** The profiler level: 0, 1 or 2. */
  | 'profilingLevel'
  /** An operation id from `currentOp`: a number, or `"shard:number"` on a sharded cluster. */
  | 'opid'
  /** A write concern: `{ w: …, j: …, wtimeout: … }`. */
  | 'writeConcern'
  | 'any'
  | { oneOf: readonly string[] };

/** The options an options document may hold, by name. */
export type OptionsSpec = Readonly<Record<string, ValueKind>>;

/** The names positional arguments are kept under. */
export type ArgumentName =
  | 'filter'
  | 'field'
  | 'pipeline'
  | 'name'
  | 'command'
  | 'verbosity'
  | 'applySkipLimit'
  // Writes
  | 'document'
  | 'documents'
  | 'update'
  | 'replacement'
  | 'operations'
  | 'keys'
  | 'index'
  | 'indexes'
  | 'definition'
  | 'newName'
  | 'dropTarget'
  | 'source'
  | 'level'
  | 'opid'
  /** The deprecated `findAndModify`'s one document. */
  | 'spec'
  /** The deprecated `remove`'s second argument: `true`, or its options. */
  | 'justOne';

export type ArgumentSpec =
  | {
      name: ArgumentName;
      kind: ValueKind;
      optional?: boolean;
    }
  /** An argument that is itself an option, such as find's projection. */
  | { option: string; kind: ValueKind; optional?: boolean }
  | {
      /** An options document, each field checked against `options`. */
      options: OptionsSpec;
      optional: true;
      /** A plain value standing for one option: `stats(1024)` is `stats({ scale: 1024 })`. */
      shorthand?: { option: string; kind: ValueKind };
    };

/** Hints shown on methods that run but are worth a word. */
export type ScriptHintCode = 'countIsDeprecated' | 'noEffect' | 'writeIsDeprecated';

/** A method later in a chain, such as `.sort(…)` after `find(…)`. */
export interface ChainSpec {
  /**
   * What the call does: sets an option of the operation (with its
   * arguments, in order), ends the chain with a number or a plan, or
   * changes nothing.
   */
  role: 'option' | 'ending' | 'explain' | 'nothing';
  args: readonly ArgumentSpec[];
  /** The options its arguments set, in order (for `role: 'option'`). */
  sets?: readonly string[];
  /** A value used when the call has no argument: `returnKey()` is `returnKey(true)`. */
  impliedTrue?: boolean;
  hint?: ScriptHintCode;
  /** How it reads in hover help and completion. */
  signature: string;
}

/** Methods that may follow an operation in its chain. */
export const CHAIN_METHODS = {
  sort: { role: 'option', args: [{ option: 'sort', kind: 'sort' }], signature: 'sort(sort)' },
  projection: {
    role: 'option',
    args: [{ option: 'projection', kind: 'document' }],
    signature: 'projection(projection)',
  },
  skip: { role: 'option', args: [{ option: 'skip', kind: 'count' }], signature: 'skip(count)' },
  limit: { role: 'option', args: [{ option: 'limit', kind: 'count' }], signature: 'limit(count)' },
  hint: { role: 'option', args: [{ option: 'hint', kind: 'hint' }], signature: 'hint(index)' },
  collation: {
    role: 'option',
    args: [{ option: 'collation', kind: 'document' }],
    signature: 'collation(collation)',
  },
  comment: {
    role: 'option',
    args: [{ option: 'comment', kind: 'any' }],
    signature: 'comment(value)',
  },
  maxTimeMS: {
    role: 'option',
    args: [{ option: 'maxTimeMS', kind: 'count' }],
    signature: 'maxTimeMS(milliseconds)',
  },
  min: {
    role: 'option',
    args: [{ option: 'min', kind: 'document' }],
    signature: 'min(indexBounds)',
  },
  max: {
    role: 'option',
    args: [{ option: 'max', kind: 'document' }],
    signature: 'max(indexBounds)',
  },
  returnKey: {
    role: 'option',
    args: [{ option: 'returnKey', kind: 'boolean', optional: true }],
    impliedTrue: true,
    signature: 'returnKey(enabled?)',
  },
  showRecordId: {
    role: 'option',
    args: [{ option: 'showRecordId', kind: 'boolean', optional: true }],
    impliedTrue: true,
    signature: 'showRecordId(enabled?)',
  },
  allowDiskUse: {
    role: 'option',
    args: [{ option: 'allowDiskUse', kind: 'boolean', optional: true }],
    impliedTrue: true,
    signature: 'allowDiskUse(enabled?)',
  },
  batchSize: {
    role: 'option',
    args: [{ option: 'batchSize', kind: 'count' }],
    hint: 'noEffect',
    signature: 'batchSize(size)',
  },
  readPref: {
    role: 'option',
    args: [
      { option: 'readPreference', kind: { oneOf: READ_PREFERENCES } },
      { option: 'readPreferenceTags', kind: 'array', optional: true },
    ],
    signature: 'readPref(mode, tagSets?)',
  },
  readConcern: {
    role: 'option',
    args: [{ option: 'readConcern', kind: 'readConcern' }],
    signature: 'readConcern(level)',
  },
  noCursorTimeout: {
    role: 'option',
    args: [],
    sets: ['noCursorTimeout'],
    impliedTrue: true,
    hint: 'noEffect',
    signature: 'noCursorTimeout()',
  },
  tailable: {
    role: 'option',
    args: [{ option: 'tailable', kind: 'boolean', optional: true }],
    impliedTrue: true,
    hint: 'noEffect',
    signature: 'tailable(enabled?)',
  },
  pretty: { role: 'nothing', args: [], signature: 'pretty()' },
  toArray: { role: 'ending', args: [], signature: 'toArray()' },
  count: {
    role: 'ending',
    args: [{ name: 'applySkipLimit', kind: 'boolean', optional: true }],
    hint: 'countIsDeprecated',
    signature: 'count(applySkipLimit?)',
  },
  size: { role: 'ending', args: [], signature: 'size()' },
  itcount: { role: 'ending', args: [], signature: 'itcount()' },
  explain: {
    role: 'explain',
    args: [{ name: 'verbosity', kind: 'verbosity', optional: true }],
    signature: 'explain(verbosity?)',
  },
} as const satisfies Record<string, ChainSpec>;
export type ChainMethod = keyof typeof CHAIN_METHODS;

/** Cursor options shared by find's options document and its chain. */
const FIND_OPTIONS = {
  projection: 'document',
  sort: 'sort',
  skip: 'count',
  limit: 'count',
  hint: 'hint',
  collation: 'document',
  comment: 'any',
  maxTimeMS: 'count',
  min: 'document',
  max: 'document',
  returnKey: 'boolean',
  showRecordId: 'boolean',
  allowDiskUse: 'boolean',
  batchSize: 'count',
  readPreference: { oneOf: READ_PREFERENCES },
  readConcern: 'readConcern',
  noCursorTimeout: 'boolean',
  tailable: 'boolean',
  let: 'document',
} as const satisfies OptionsSpec;

const READ_OPTIONS = {
  comment: 'any',
  maxTimeMS: 'count',
  readPreference: { oneOf: READ_PREFERENCES },
  readConcern: 'readConcern',
} as const satisfies OptionsSpec;

const COUNT_OPTIONS = {
  ...READ_OPTIONS,
  skip: 'count',
  limit: 'count',
  hint: 'hint',
  collation: 'document',
} as const satisfies OptionsSpec;

const AGGREGATE_OPTIONS = {
  ...READ_OPTIONS,
  allowDiskUse: 'boolean',
  batchSize: 'count',
  bypassDocumentValidation: 'boolean',
  collation: 'document',
  hint: 'hint',
  let: 'document',
} as const satisfies OptionsSpec;

const WATCH_OPTIONS = {
  fullDocument: { oneOf: ['default', 'updateLookup', 'whenAvailable', 'required'] },
  fullDocumentBeforeChange: { oneOf: ['off', 'whenAvailable', 'required'] },
  resumeAfter: 'document',
  startAfter: 'document',
  startAtOperationTime: 'timestamp',
  batchSize: 'count',
  collation: 'document',
  showExpandedEvents: 'boolean',
  comment: 'any',
} as const satisfies OptionsSpec;

/** Users and roles are never read with their credentials: `showCredentials` is not an option. */
const USER_OPTIONS = {
  showCustomData: 'boolean',
  showPrivileges: 'boolean',
  showAuthenticationRestrictions: 'boolean',
} as const satisfies OptionsSpec;

const ROLE_OPTIONS = {
  showPrivileges: 'boolean',
  showBuiltinRoles: 'boolean',
  showAuthenticationRestrictions: 'boolean',
} as const satisfies OptionsSpec;

const WRITE_CONCERN = { writeConcern: 'writeConcern' } as const satisfies OptionsSpec;

const INSERT_OPTIONS = {
  ...WRITE_CONCERN,
  comment: 'any',
  bypassDocumentValidation: 'boolean',
} as const satisfies OptionsSpec;

const DELETE_OPTIONS = {
  ...WRITE_CONCERN,
  comment: 'any',
  collation: 'document',
  hint: 'hint',
  let: 'document',
} as const satisfies OptionsSpec;

const REPLACE_OPTIONS = {
  ...DELETE_OPTIONS,
  upsert: 'boolean',
  bypassDocumentValidation: 'boolean',
} as const satisfies OptionsSpec;

const UPDATE_OPTIONS = {
  ...REPLACE_OPTIONS,
  arrayFilters: 'documents',
} as const satisfies OptionsSpec;

const FIND_AND_DELETE_OPTIONS = {
  ...DELETE_OPTIONS,
  projection: 'document',
  sort: 'sort',
  maxTimeMS: 'count',
} as const satisfies OptionsSpec;

const FIND_AND_REPLACE_OPTIONS = {
  ...FIND_AND_DELETE_OPTIONS,
  upsert: 'boolean',
  bypassDocumentValidation: 'boolean',
  returnDocument: { oneOf: ['before', 'after'] },
  /** The shell's older way to say `returnDocument: "after"`. */
  returnNewDocument: 'boolean',
} as const satisfies OptionsSpec;

const INDEX_OPTIONS = {
  name: 'string',
  unique: 'boolean',
  sparse: 'boolean',
  hidden: 'boolean',
  expireAfterSeconds: 'count',
  partialFilterExpression: 'document',
  collation: 'document',
  wildcardProjection: 'document',
  weights: 'document',
  default_language: 'string',
  language_override: 'string',
  textIndexVersion: 'count',
  '2dsphereIndexVersion': 'count',
  bits: 'count',
  min: 'any',
  max: 'any',
  storageEngine: 'document',
  comment: 'any',
  ...WRITE_CONCERN,
} as const satisfies OptionsSpec;

const CREATE_COLLECTION_OPTIONS = {
  capped: 'boolean',
  size: 'count',
  max: 'count',
  validator: 'document',
  validationLevel: { oneOf: ['off', 'strict', 'moderate'] },
  validationAction: { oneOf: ['error', 'warn', 'errorAndLog'] },
  timeseries: 'document',
  expireAfterSeconds: 'count',
  clusteredIndex: 'document',
  changeStreamPreAndPostImages: 'document',
  collation: 'document',
  storageEngine: 'document',
  indexOptionDefaults: 'document',
  comment: 'any',
  ...WRITE_CONCERN,
} as const satisfies OptionsSpec;

/** What a method returns, which decides the result tab's view. */
export type ResultShape =
  | 'documents'
  | 'document'
  | 'values'
  | 'value'
  | 'stream'
  /** A write: a summary of what changed, or the document a `findOneAnd…` returns. */
  | 'write'
  /** Depends on the chain's ending (find) or the command (runCommand). */
  | 'varies';

export interface OperationSpec {
  scope: 'collection' | 'database';
  /** The name as typed after `db.` or `db.collection.`. */
  method: string;
  args: readonly ArgumentSpec[];
  /** Methods that may follow it. */
  chain?: readonly ChainMethod[];
  /** Whether `db.coll.explain().method(…)` may explain it. */
  explainable?: boolean;
  hint?: ScriptHintCode;
  result: ResultShape;
  signature: string;
  /** It changes data or schema: it runs only after a preview and confirmation, never on read-only connections. */
  write?: true;
  /** A deprecated write, and the operations it may run as (decided by its arguments). */
  runsAs?: readonly string[];
}

const CURSOR_CHAIN = [
  'sort',
  'projection',
  'skip',
  'limit',
  'hint',
  'collation',
  'comment',
  'maxTimeMS',
  'min',
  'max',
  'returnKey',
  'showRecordId',
  'allowDiskUse',
  'batchSize',
  'readPref',
  'readConcern',
  'noCursorTimeout',
  'tailable',
  'pretty',
  'toArray',
  'count',
  'size',
  'itcount',
  'explain',
] as const satisfies readonly ChainMethod[];

const AGGREGATE_CHAIN = ['pretty', 'toArray', 'itcount', 'explain'] as const;

const none: readonly ArgumentSpec[] = [];

/**
 * Every operation, keyed by how main names it: collection methods by their
 * name, database methods with `db.` in front.
 */
export const SCRIPT_OPERATIONS = {
  find: {
    scope: 'collection',
    method: 'find',
    args: [
      { name: 'filter', kind: 'document', optional: true },
      { option: 'projection', kind: 'document', optional: true },
      { options: FIND_OPTIONS, optional: true },
    ],
    chain: CURSOR_CHAIN,
    explainable: true,
    result: 'varies',
    signature: 'find(filter?, projection?, options?)',
  },
  findOne: {
    scope: 'collection',
    method: 'findOne',
    args: [
      { name: 'filter', kind: 'document', optional: true },
      { option: 'projection', kind: 'document', optional: true },
      {
        options: {
          ...READ_OPTIONS,
          sort: 'sort',
          skip: 'count',
          hint: 'hint',
          collation: 'document',
          min: 'document',
          max: 'document',
          returnKey: 'boolean',
          showRecordId: 'boolean',
          let: 'document',
        },
        optional: true,
      },
    ],
    result: 'document',
    signature: 'findOne(filter?, projection?, options?)',
  },
  countDocuments: {
    scope: 'collection',
    method: 'countDocuments',
    args: [
      { name: 'filter', kind: 'document', optional: true },
      { options: COUNT_OPTIONS, optional: true },
    ],
    result: 'value',
    signature: 'countDocuments(filter?, options?)',
  },
  count: {
    scope: 'collection',
    method: 'count',
    args: [
      { name: 'filter', kind: 'document', optional: true },
      { options: COUNT_OPTIONS, optional: true },
    ],
    explainable: true,
    hint: 'countIsDeprecated',
    result: 'value',
    signature: 'count(filter?, options?)',
  },
  estimatedDocumentCount: {
    scope: 'collection',
    method: 'estimatedDocumentCount',
    args: [{ options: READ_OPTIONS, optional: true }],
    result: 'value',
    signature: 'estimatedDocumentCount(options?)',
  },
  distinct: {
    scope: 'collection',
    method: 'distinct',
    args: [
      { name: 'field', kind: 'string' },
      { name: 'filter', kind: 'document', optional: true },
      { options: { ...READ_OPTIONS, collation: 'document', hint: 'hint' }, optional: true },
    ],
    explainable: true,
    result: 'values',
    signature: 'distinct(field, filter?, options?)',
  },
  aggregate: {
    scope: 'collection',
    method: 'aggregate',
    args: [
      { name: 'pipeline', kind: 'pipeline' },
      { options: AGGREGATE_OPTIONS, optional: true },
    ],
    chain: AGGREGATE_CHAIN,
    explainable: true,
    result: 'documents',
    signature: 'aggregate(pipeline, options?)',
  },
  watch: {
    scope: 'collection',
    method: 'watch',
    args: [
      { name: 'pipeline', kind: 'pipeline', optional: true },
      { options: WATCH_OPTIONS, optional: true },
    ],
    result: 'stream',
    signature: 'watch(pipeline?, options?)',
  },
  getIndexes: {
    scope: 'collection',
    method: 'getIndexes',
    args: none,
    result: 'documents',
    signature: 'getIndexes()',
  },
  getIndexKeys: {
    scope: 'collection',
    method: 'getIndexKeys',
    args: none,
    result: 'documents',
    signature: 'getIndexKeys()',
  },
  stats: {
    scope: 'collection',
    method: 'stats',
    args: [
      {
        options: { scale: 'count', indexDetails: 'boolean' },
        optional: true,
        shorthand: { option: 'scale', kind: 'count' },
      },
    ],
    result: 'document',
    signature: 'stats(scale? | options?)',
  },
  dataSize: {
    scope: 'collection',
    method: 'dataSize',
    args: none,
    result: 'value',
    signature: 'dataSize()',
  },
  storageSize: {
    scope: 'collection',
    method: 'storageSize',
    args: none,
    result: 'value',
    signature: 'storageSize()',
  },
  totalIndexSize: {
    scope: 'collection',
    method: 'totalIndexSize',
    args: none,
    result: 'value',
    signature: 'totalIndexSize()',
  },
  totalSize: {
    scope: 'collection',
    method: 'totalSize',
    args: none,
    result: 'value',
    signature: 'totalSize()',
  },
  isCapped: {
    scope: 'collection',
    method: 'isCapped',
    args: none,
    result: 'value',
    signature: 'isCapped()',
  },
  latencyStats: {
    scope: 'collection',
    method: 'latencyStats',
    args: [{ options: { histograms: 'boolean' }, optional: true }],
    result: 'documents',
    signature: 'latencyStats(options?)',
  },
  getShardDistribution: {
    scope: 'collection',
    method: 'getShardDistribution',
    args: none,
    result: 'documents',
    signature: 'getShardDistribution()',
  },
  getSearchIndexes: {
    scope: 'collection',
    method: 'getSearchIndexes',
    args: [{ name: 'name', kind: 'string', optional: true }],
    result: 'documents',
    signature: 'getSearchIndexes(name?)',
  },
  'db.getCollectionNames': {
    scope: 'database',
    method: 'getCollectionNames',
    args: none,
    result: 'values',
    signature: 'db.getCollectionNames()',
  },
  'db.getCollectionInfos': {
    scope: 'database',
    method: 'getCollectionInfos',
    args: [
      { name: 'filter', kind: 'document', optional: true },
      { options: { nameOnly: 'boolean', authorizedCollections: 'boolean' }, optional: true },
    ],
    result: 'documents',
    signature: 'db.getCollectionInfos(filter?, options?)',
  },
  'db.stats': {
    scope: 'database',
    method: 'stats',
    args: [
      {
        options: { scale: 'count', freeStorage: 'boolean' },
        optional: true,
        shorthand: { option: 'scale', kind: 'count' },
      },
    ],
    result: 'document',
    signature: 'db.stats(scale? | options?)',
  },
  'db.version': {
    scope: 'database',
    method: 'version',
    args: none,
    result: 'value',
    signature: 'db.version()',
  },
  'db.serverStatus': {
    scope: 'database',
    method: 'serverStatus',
    args: [{ name: 'filter', kind: 'document', optional: true }],
    result: 'document',
    signature: 'db.serverStatus(sections?)',
  },
  'db.hostInfo': {
    scope: 'database',
    method: 'hostInfo',
    args: none,
    result: 'document',
    signature: 'db.hostInfo()',
  },
  'db.getProfilingStatus': {
    scope: 'database',
    method: 'getProfilingStatus',
    args: none,
    result: 'document',
    signature: 'db.getProfilingStatus()',
  },
  'db.currentOp': {
    scope: 'database',
    method: 'currentOp',
    args: [{ name: 'filter', kind: 'documentOrBoolean', optional: true }],
    result: 'documents',
    signature: 'db.currentOp(all? | filter?)',
  },
  'db.aggregate': {
    scope: 'database',
    method: 'aggregate',
    args: [
      { name: 'pipeline', kind: 'pipeline' },
      { options: AGGREGATE_OPTIONS, optional: true },
    ],
    chain: ['pretty', 'toArray', 'itcount'],
    result: 'documents',
    signature: 'db.aggregate(pipeline, options?)',
  },
  'db.watch': {
    scope: 'database',
    method: 'watch',
    args: [
      { name: 'pipeline', kind: 'pipeline', optional: true },
      { options: WATCH_OPTIONS, optional: true },
    ],
    result: 'stream',
    signature: 'db.watch(pipeline?, options?)',
  },
  'db.getUsers': {
    scope: 'database',
    method: 'getUsers',
    args: [{ options: { ...USER_OPTIONS, filter: 'document' }, optional: true }],
    result: 'documents',
    signature: 'db.getUsers(options?)',
  },
  'db.getUser': {
    scope: 'database',
    method: 'getUser',
    args: [
      { name: 'name', kind: 'string' },
      { options: USER_OPTIONS, optional: true },
    ],
    result: 'document',
    signature: 'db.getUser(name, options?)',
  },
  'db.getRoles': {
    scope: 'database',
    method: 'getRoles',
    args: [{ options: ROLE_OPTIONS, optional: true }],
    result: 'documents',
    signature: 'db.getRoles(options?)',
  },
  'db.getRole': {
    scope: 'database',
    method: 'getRole',
    args: [
      { name: 'name', kind: 'string' },
      { options: ROLE_OPTIONS, optional: true },
    ],
    result: 'document',
    signature: 'db.getRole(name, options?)',
  },
  'db.runCommand': {
    scope: 'database',
    method: 'runCommand',
    args: [{ name: 'command', kind: 'command' }],
    result: 'varies',
    signature: 'db.runCommand(command)',
  },
  'db.adminCommand': {
    scope: 'database',
    method: 'adminCommand',
    args: [{ name: 'command', kind: 'command' }],
    result: 'varies',
    signature: 'db.adminCommand(command)',
  },
  insertOne: {
    scope: 'collection',
    method: 'insertOne',
    args: [
      { name: 'document', kind: 'document' },
      { options: INSERT_OPTIONS, optional: true },
    ],
    result: 'write',
    write: true,
    signature: 'insertOne(document, options?)',
  },
  insertMany: {
    scope: 'collection',
    method: 'insertMany',
    args: [
      { name: 'documents', kind: 'documents' },
      { options: { ...INSERT_OPTIONS, ordered: 'boolean' }, optional: true },
    ],
    result: 'write',
    write: true,
    signature: 'insertMany(documents, options?)',
  },
  updateOne: {
    scope: 'collection',
    method: 'updateOne',
    args: [
      { name: 'filter', kind: 'document' },
      { name: 'update', kind: 'update' },
      { options: { ...UPDATE_OPTIONS, sort: 'sort' }, optional: true },
    ],
    result: 'write',
    write: true,
    signature: 'updateOne(filter, update, options?)',
  },
  updateMany: {
    scope: 'collection',
    method: 'updateMany',
    args: [
      { name: 'filter', kind: 'document' },
      { name: 'update', kind: 'update' },
      { options: UPDATE_OPTIONS, optional: true },
    ],
    result: 'write',
    write: true,
    signature: 'updateMany(filter, update, options?)',
  },
  replaceOne: {
    scope: 'collection',
    method: 'replaceOne',
    args: [
      { name: 'filter', kind: 'document' },
      { name: 'replacement', kind: 'replacement' },
      { options: { ...REPLACE_OPTIONS, sort: 'sort' }, optional: true },
    ],
    result: 'write',
    write: true,
    signature: 'replaceOne(filter, replacement, options?)',
  },
  deleteOne: {
    scope: 'collection',
    method: 'deleteOne',
    args: [
      { name: 'filter', kind: 'document' },
      { options: DELETE_OPTIONS, optional: true },
    ],
    result: 'write',
    write: true,
    signature: 'deleteOne(filter, options?)',
  },
  deleteMany: {
    scope: 'collection',
    method: 'deleteMany',
    args: [
      { name: 'filter', kind: 'document' },
      { options: DELETE_OPTIONS, optional: true },
    ],
    result: 'write',
    write: true,
    signature: 'deleteMany(filter, options?)',
  },
  findOneAndUpdate: {
    scope: 'collection',
    method: 'findOneAndUpdate',
    args: [
      { name: 'filter', kind: 'document' },
      { name: 'update', kind: 'update' },
      { options: { ...FIND_AND_REPLACE_OPTIONS, arrayFilters: 'documents' }, optional: true },
    ],
    result: 'write',
    write: true,
    signature: 'findOneAndUpdate(filter, update, options?)',
  },
  findOneAndReplace: {
    scope: 'collection',
    method: 'findOneAndReplace',
    args: [
      { name: 'filter', kind: 'document' },
      { name: 'replacement', kind: 'replacement' },
      { options: FIND_AND_REPLACE_OPTIONS, optional: true },
    ],
    result: 'write',
    write: true,
    signature: 'findOneAndReplace(filter, replacement, options?)',
  },
  findOneAndDelete: {
    scope: 'collection',
    method: 'findOneAndDelete',
    args: [
      { name: 'filter', kind: 'document' },
      { options: FIND_AND_DELETE_OPTIONS, optional: true },
    ],
    result: 'write',
    write: true,
    signature: 'findOneAndDelete(filter, options?)',
  },
  bulkWrite: {
    scope: 'collection',
    method: 'bulkWrite',
    args: [
      { name: 'operations', kind: 'bulkOperations' },
      {
        options: { ...INSERT_OPTIONS, ordered: 'boolean', let: 'document' },
        optional: true,
      },
    ],
    result: 'write',
    write: true,
    signature: 'bulkWrite(operations, options?)',
  },
  insert: {
    scope: 'collection',
    method: 'insert',
    args: [
      { name: 'documents', kind: 'documentOrDocuments' },
      { options: { ...INSERT_OPTIONS, ordered: 'boolean' }, optional: true },
    ],
    hint: 'writeIsDeprecated',
    result: 'write',
    write: true,
    runsAs: ['insertOne', 'insertMany'],
    signature: 'insert(documents, options?)',
  },
  update: {
    scope: 'collection',
    method: 'update',
    args: [
      { name: 'filter', kind: 'document' },
      { name: 'update', kind: 'updateOrReplacement' },
      { options: { ...UPDATE_OPTIONS, multi: 'boolean' }, optional: true },
    ],
    hint: 'writeIsDeprecated',
    result: 'write',
    write: true,
    runsAs: ['updateOne', 'updateMany', 'replaceOne'],
    signature: 'update(filter, update, options?)',
  },
  remove: {
    scope: 'collection',
    method: 'remove',
    args: [
      { name: 'filter', kind: 'document' },
      {
        options: { ...DELETE_OPTIONS, justOne: 'boolean' },
        optional: true,
        shorthand: { option: 'justOne', kind: 'boolean' },
      },
    ],
    hint: 'writeIsDeprecated',
    result: 'write',
    write: true,
    runsAs: ['deleteOne', 'deleteMany'],
    signature: 'remove(filter, justOne? | options?)',
  },
  save: {
    scope: 'collection',
    method: 'save',
    args: [
      { name: 'document', kind: 'document' },
      { options: WRITE_CONCERN, optional: true },
    ],
    hint: 'writeIsDeprecated',
    result: 'write',
    write: true,
    runsAs: ['insertOne', 'replaceOne'],
    signature: 'save(document, options?)',
  },
  findAndModify: {
    scope: 'collection',
    method: 'findAndModify',
    args: [
      {
        options: {
          query: 'document',
          sort: 'sort',
          update: 'updateOrReplacement',
          remove: 'boolean',
          new: 'boolean',
          fields: 'document',
          upsert: 'boolean',
          arrayFilters: 'documents',
          collation: 'document',
          hint: 'hint',
          let: 'document',
          maxTimeMS: 'count',
          bypassDocumentValidation: 'boolean',
          comment: 'any',
          ...WRITE_CONCERN,
        },
        optional: true,
      },
    ],
    hint: 'writeIsDeprecated',
    result: 'write',
    write: true,
    runsAs: ['findOneAndUpdate', 'findOneAndReplace', 'findOneAndDelete'],
    signature: 'findAndModify(spec)',
  },
  createIndex: {
    scope: 'collection',
    method: 'createIndex',
    args: [
      { name: 'keys', kind: 'document' },
      { options: INDEX_OPTIONS, optional: true },
    ],
    result: 'write',
    write: true,
    signature: 'createIndex(keys, options?)',
  },
  createIndexes: {
    scope: 'collection',
    method: 'createIndexes',
    args: [
      { name: 'keys', kind: 'documents' },
      { options: INDEX_OPTIONS, optional: true },
    ],
    result: 'write',
    write: true,
    signature: 'createIndexes(keyPatterns, options?)',
  },
  dropIndex: {
    scope: 'collection',
    method: 'dropIndex',
    args: [{ name: 'index', kind: 'hint' }],
    result: 'write',
    write: true,
    signature: 'dropIndex(index)',
  },
  dropIndexes: {
    scope: 'collection',
    method: 'dropIndexes',
    args: [{ name: 'indexes', kind: 'indexNames', optional: true }],
    result: 'write',
    write: true,
    signature: 'dropIndexes(indexes?)',
  },
  hideIndex: {
    scope: 'collection',
    method: 'hideIndex',
    args: [{ name: 'index', kind: 'hint' }],
    result: 'write',
    write: true,
    signature: 'hideIndex(index)',
  },
  unhideIndex: {
    scope: 'collection',
    method: 'unhideIndex',
    args: [{ name: 'index', kind: 'hint' }],
    result: 'write',
    write: true,
    signature: 'unhideIndex(index)',
  },
  createSearchIndex: {
    scope: 'collection',
    method: 'createSearchIndex',
    args: [
      { name: 'name', kind: 'nameOrDocument' },
      { name: 'definition', kind: 'document', optional: true },
    ],
    result: 'write',
    write: true,
    signature: 'createSearchIndex(name | description, definition?)',
  },
  updateSearchIndex: {
    scope: 'collection',
    method: 'updateSearchIndex',
    args: [
      { name: 'name', kind: 'string' },
      { name: 'definition', kind: 'document' },
    ],
    result: 'write',
    write: true,
    signature: 'updateSearchIndex(name, definition)',
  },
  dropSearchIndex: {
    scope: 'collection',
    method: 'dropSearchIndex',
    args: [{ name: 'name', kind: 'string' }],
    result: 'write',
    write: true,
    signature: 'dropSearchIndex(name)',
  },
  renameCollection: {
    scope: 'collection',
    method: 'renameCollection',
    args: [
      { name: 'newName', kind: 'string' },
      { name: 'dropTarget', kind: 'boolean', optional: true },
    ],
    result: 'write',
    write: true,
    signature: 'renameCollection(newName, dropTarget?)',
  },
  validate: {
    scope: 'collection',
    method: 'validate',
    args: [
      {
        options: { full: 'boolean', metadata: 'boolean', checkBSONConformance: 'boolean' },
        optional: true,
        shorthand: { option: 'full', kind: 'boolean' },
      },
    ],
    result: 'write',
    write: true,
    signature: 'validate(full? | options?)',
  },
  drop: {
    scope: 'collection',
    method: 'drop',
    args: [{ options: WRITE_CONCERN, optional: true }],
    result: 'write',
    write: true,
    signature: 'drop(options?)',
  },
  'db.createCollection': {
    scope: 'database',
    method: 'createCollection',
    args: [
      { name: 'name', kind: 'string' },
      { options: CREATE_COLLECTION_OPTIONS, optional: true },
    ],
    result: 'write',
    write: true,
    signature: 'db.createCollection(name, options?)',
  },
  'db.createView': {
    scope: 'database',
    method: 'createView',
    args: [
      { name: 'name', kind: 'string' },
      { name: 'source', kind: 'string' },
      { name: 'pipeline', kind: 'pipeline' },
      { options: { collation: 'document', comment: 'any', ...WRITE_CONCERN }, optional: true },
    ],
    result: 'write',
    write: true,
    signature: 'db.createView(name, source, pipeline, options?)',
  },
  'db.setProfilingLevel': {
    scope: 'database',
    method: 'setProfilingLevel',
    args: [
      { name: 'level', kind: 'profilingLevel' },
      {
        options: { slowms: 'count', sampleRate: 'any', filter: 'document' },
        optional: true,
        shorthand: { option: 'slowms', kind: 'count' },
      },
    ],
    result: 'write',
    write: true,
    signature: 'db.setProfilingLevel(level, slowms? | options?)',
  },
  'db.killOp': {
    scope: 'database',
    method: 'killOp',
    args: [{ name: 'opid', kind: 'opid' }],
    result: 'write',
    write: true,
    signature: 'db.killOp(opid)',
  },
  'db.dropDatabase': {
    scope: 'database',
    method: 'dropDatabase',
    args: [{ options: WRITE_CONCERN, optional: true }],
    result: 'write',
    write: true,
    signature: 'db.dropDatabase(options?)',
  },
} as const satisfies Record<string, OperationSpec>;
export type ScriptOperation = keyof typeof SCRIPT_OPERATIONS;

const operationEntries = Object.entries(SCRIPT_OPERATIONS) as [ScriptOperation, OperationSpec][];

/** The operation a collection or database method names, if Script mode has it. */
export function operationNamed(
  scope: OperationSpec['scope'],
  method: string,
): ScriptOperation | undefined {
  return operationEntries.find(([, spec]) => spec.scope === scope && spec.method === method)?.[0];
}

export function operationSpec(operation: ScriptOperation): OperationSpec {
  return SCRIPT_OPERATIONS[operation];
}

/** Deprecated writes: the parser reads each as the modern operation it runs as. */
export type DeprecatedWrite = 'insert' | 'update' | 'remove' | 'save' | 'findAndModify';

/** An operation a statement can hold once read: every one but the deprecated writes. */
export type StatementOperation = Exclude<ScriptOperation, DeprecatedWrite>;

/** Operations that change data or schema. */
export type WriteOperation = {
  [K in StatementOperation]: (typeof SCRIPT_OPERATIONS)[K] extends { write: true } ? K : never;
}[StatementOperation];

/** Operations that only read. */
export type ReadOperation = Exclude<StatementOperation, WriteOperation>;

/** Whether an operation changes data or schema. */
export function isWriteOperation(operation: ScriptOperation): operation is WriteOperation {
  return (SCRIPT_OPERATIONS[operation] as OperationSpec).write === true;
}

/** The operations of a bulkWrite, and the fields each takes. */
export const BULK_OPERATIONS = {
  insertOne: { document: 'document' },
  updateOne: {
    filter: 'document',
    update: 'update',
    upsert: 'boolean',
    arrayFilters: 'documents',
    collation: 'document',
    hint: 'hint',
    sort: 'sort',
  },
  updateMany: {
    filter: 'document',
    update: 'update',
    upsert: 'boolean',
    arrayFilters: 'documents',
    collation: 'document',
    hint: 'hint',
  },
  replaceOne: {
    filter: 'document',
    replacement: 'replacement',
    upsert: 'boolean',
    collation: 'document',
    hint: 'hint',
    sort: 'sort',
  },
  deleteOne: { filter: 'document', collation: 'document', hint: 'hint' },
  deleteMany: { filter: 'document', collation: 'document', hint: 'hint' },
} as const satisfies Record<string, OptionsSpec>;
export type BulkOperation = keyof typeof BULK_OPERATIONS;

/** The fields each bulk operation must have. */
export const BULK_REQUIRED: Readonly<Record<BulkOperation, readonly string[]>> = {
  insertOne: ['document'],
  updateOne: ['filter', 'update'],
  updateMany: ['filter', 'update'],
  replaceOne: ['filter', 'replacement'],
  deleteOne: ['filter'],
  deleteMany: ['filter'],
};

export function isChainMethod(name: string): name is ChainMethod {
  return Object.hasOwn(CHAIN_METHODS, name);
}

/** The methods that may be called on a collection or on `db`, by name. */
export function methodsOf(scope: OperationSpec['scope']): string[] {
  return operationEntries.filter(([, spec]) => spec.scope === scope).map(([, spec]) => spec.method);
}

/**
 * Names that belong to the Shell (Milestone 7): user and role management,
 * which handle passwords, replica set and sharding administration, other
 * databases, client-side encryption, and anything that needs JavaScript.
 */
export const LEFT_TO_SHELL = {
  statement: new Set([
    'rs',
    'sh',
    'use',
    'show',
    'load',
    'print',
    'printjson',
    'sleep',
    'var',
    'let',
    'const',
    'function',
    'for',
    'while',
    'do',
    'if',
    'Mongo',
    'connect',
    'exit',
    'quit',
    'it',
  ]),
  database: new Set([
    'getSiblingDB',
    'getMongo',
    'createUser',
    'updateUser',
    'dropUser',
    'dropAllUsers',
    'changeUserPassword',
    'grantRolesToUser',
    'revokeRolesFromUser',
    'createRole',
    'updateRole',
    'dropRole',
    'dropAllRoles',
    'grantPrivilegesToRole',
    'revokePrivilegesFromRole',
    'grantRolesToRole',
    'revokeRolesFromRole',
    'auth',
    'logout',
    'eval',
    'loadServerScripts',
    'shutdownServer',
    'fsyncLock',
    'fsyncUnlock',
  ]),
  collection: new Set(['mapReduce', 'getMongo']),
  chain: new Set(['forEach', 'map', 'next', 'hasNext', 'tryNext', 'close', 'objsLeftInBatch']),
} as const;
