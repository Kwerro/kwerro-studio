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
  | 'any'
  | { oneOf: readonly string[] };

/** The options an options document may hold, by name. */
export type OptionsSpec = Readonly<Record<string, ValueKind>>;

/** The names positional arguments are kept under. */
export type ArgumentName =
  'filter' | 'field' | 'pipeline' | 'name' | 'command' | 'verbosity' | 'applySkipLimit';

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
export type ScriptHintCode = 'countIsDeprecated' | 'noEffect';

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

/** What a method returns, which decides the result tab's view. */
export type ResultShape =
  | 'documents'
  | 'document'
  | 'values'
  | 'value'
  | 'stream'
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
