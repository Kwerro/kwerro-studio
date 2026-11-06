// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BsonDecodeError,
  FileFormatError,
  decodeBsonDocument,
  fieldOf,
  readDumpMetadata,
  type BsonDocument,
  type BsonValue,
} from '@burrowly/core';
import {
  MAX_RESTORE_LEFT_OUT,
  RESTORE_STAGING_PATTERN,
  SYSTEM_COLLECTION_PREFIX,
  SYSTEM_DATABASES,
  type CollectionType,
  type DumpCollectionType,
  type DumpNamespace,
  type RestoreCollection,
  type RestoreLeftOutReason,
  type RestoreNote,
  type RestorePreviewRequest,
  type RestoreSection,
} from '@burrowly/shared';
import type { RestoreTargetListing } from '../edit/restore-writes';
import { UserFacingError } from '../ipc/user-facing-error';

/*
 * What a restore will do, worked out before anything is sent. Everything a
 * dump names is untrusted: a crafted dump could name `admin.system.users`,
 * or carry options the server would act on. So system databases and
 * collections are never written, apart from the buckets of a time-series
 * collection the dump also restores, and only listed options and index
 * fields pass. What is left out is listed, never dropped silently.
 */

const BUCKETS_PREFIX = `${SYSTEM_COLLECTION_PREFIX}buckets.`;
/** The server's limit for a database and collection name together, with the dot. */
const MAX_NAMESPACE_BYTES = 255;

/** Options each kind of collection may be created with. */
const ALLOWED_OPTIONS: Record<DumpCollectionType, ReadonlySet<string>> = {
  collection: new Set([
    'capped',
    'size',
    'max',
    'validator',
    'validationLevel',
    'validationAction',
    'collation',
    'clusteredIndex',
    'expireAfterSeconds',
    'changeStreamPreAndPostImages',
  ]),
  timeseries: new Set(['timeseries', 'expireAfterSeconds', 'collation']),
  view: new Set(['viewOn', 'pipeline', 'collation']),
};

/** Index fields the server takes in `createIndexes`. */
const ALLOWED_INDEX_FIELDS = new Set([
  'v',
  'key',
  'name',
  'unique',
  'sparse',
  'partialFilterExpression',
  'expireAfterSeconds',
  'hidden',
  'collation',
  'weights',
  'default_language',
  'language_override',
  'textIndexVersion',
  '2dsphereIndexVersion',
  'bits',
  'min',
  'max',
  'wildcardProjection',
]);
/** Fields older servers wrote into every index, which newer ones refuse. Left out quietly. */
const OBSOLETE_INDEX_FIELDS = new Set(['ns', 'background']);

/** Operators that run JavaScript on the server. */
const SCRIPT_OPERATORS = new Set(['$where', '$function', '$accumulator']);

const encoder = new TextEncoder();

/** One collection of the dump, and what the restore does with it. */
export interface RestoreItem extends RestoreCollection {
  /** Allowed options only. */
  options: BsonDocument;
  /** Allowed indexes only, without `_id`. */
  specs: BsonDocument[];
  /** The kind of the target's collection of that name; null when there is none. */
  targetType: CollectionType | null;
  /** Where its documents are in the dump; null when it has none to read. */
  section: RestoreSection | null;
}

export interface RestorePlan {
  databases: string[];
  sourceDatabase: string;
  items: RestoreItem[];
  leftOut: { name: string; reason: RestoreLeftOutReason }[];
  leftOutCount: number;
  leftovers: string[];
  needsConfirmation: boolean;
  confirmationName: string;
  /** The collections whose documents are read, in the order the host is asked for them. */
  sections: RestoreSection[];
  /** The item each section is for. */
  sectionItems: number[];
}

const isSystem = (name: string) => name.startsWith(SYSTEM_COLLECTION_PREFIX);

/** A name the server would take for a collection of this database. */
function fitsName(database: string, collection: string): boolean {
  return (
    collection.length > 0 &&
    !collection.includes('\0') &&
    !collection.startsWith('$') &&
    encoder.encode(`${database}.${collection}`).length <= MAX_NAMESPACE_BYTES
  );
}

/** Whether a value holds a JavaScript operator, at any depth. */
function runsScript(value: BsonValue | undefined): boolean {
  if (value?.type === 'document') {
    return value.fields.some(([name, field]) => SCRIPT_OPERATORS.has(name) || runsScript(field));
  }
  return value?.type === 'array' ? value.items.some(runsScript) : false;
}

const document = (fields: [string, BsonValue][]): BsonDocument => ({ type: 'document', fields });

/** An index as the server is asked to build it; undefined for one it must not get. */
function allowedIndex(index: BsonDocument, notes: Set<RestoreNote>): BsonDocument | undefined {
  const name = fieldOf(index, 'name');
  const key = fieldOf(index, 'key');
  if (name?.type !== 'string' || key?.type !== 'document' || key.fields.length === 0) {
    notes.add('indexesLeftOut');
    return undefined;
  }
  if (name.value === '_id_' || fieldOf(index, 'clustered') !== undefined) return undefined;
  const kept = index.fields.filter(([field]) => {
    if (ALLOWED_INDEX_FIELDS.has(field)) return true;
    if (!OBSOLETE_INDEX_FIELDS.has(field)) notes.add('indexesLeftOut');
    return false;
  });
  if (fieldOf(index, 'expireAfterSeconds') !== undefined) notes.add('ttl');
  if (runsScript(fieldOf(index, 'partialFilterExpression'))) notes.add('script');
  return document(kept);
}

interface Described {
  type: DumpCollectionType;
  options: BsonDocument;
  specs: BsonDocument[];
  notes: Set<RestoreNote>;
  viewOn: string | null;
}

/** A namespace's metadata, checked; a reason when it cannot be restored. */
function describe(namespace: DumpNamespace): Described | RestoreLeftOutReason {
  if (namespace.badMetadata) return 'badMetadata';
  const notes = new Set<RestoreNote>();
  if (namespace.metadata === null) {
    notes.add('noMetadata');
    return { type: 'collection', options: document([]), specs: [], notes, viewOn: null };
  }
  let metadata;
  try {
    metadata = readDumpMetadata(decodeBsonDocument(namespace.metadata));
  } catch (error: unknown) {
    if (error instanceof BsonDecodeError || error instanceof FileFormatError) return 'badMetadata';
    throw error;
  }
  const type = metadata.type ?? 'collection';
  if (type !== 'collection' && type !== 'view' && type !== 'timeseries') return 'unknownType';

  const allowed = ALLOWED_OPTIONS[type];
  const options = document(
    metadata.options.fields.filter(([name]) => {
      if (allowed.has(name)) return true;
      notes.add('optionsLeftOut');
      return false;
    }),
  );
  if (fieldOf(options, 'expireAfterSeconds') !== undefined) notes.add('ttl');
  if (runsScript(fieldOf(options, 'validator')) || runsScript(fieldOf(options, 'pipeline'))) {
    notes.add('script');
  }

  let viewOn: string | null = null;
  if (type === 'view') {
    const source = fieldOf(options, 'viewOn');
    const pipeline = fieldOf(options, 'pipeline');
    if (source?.type !== 'string' || (pipeline !== undefined && pipeline.type !== 'array')) {
      return 'badMetadata';
    }
    viewOn = source.value;
  }
  if (type === 'timeseries' && fieldOf(options, 'timeseries')?.type !== 'document') {
    return 'badMetadata';
  }
  const specs =
    type === 'view' ? [] : metadata.indexes.flatMap((index) => allowedIndex(index, notes) ?? []);
  return { type, options, specs, notes, viewOn };
}

function actionFor(type: DumpCollectionType, target: CollectionType | null, replace: boolean) {
  if (target === null) return { action: 'create' as const, clash: false };
  const clash = target !== type;
  if (replace) return { action: 'replace' as const, clash };
  // Documents go into a collection of the same kind; a view is already there.
  return { action: clash || type === 'view' ? ('keep' as const) : ('add' as const), clash };
}

/** The databases of a dump a restore may read from: never a system one. */
export function restorableDatabases(namespaces: readonly DumpNamespace[]): string[] {
  return [...new Set(namespaces.map(({ database }) => database))].filter(
    (name) => !SYSTEM_DATABASES.includes(name),
  );
}

/**
 * Plans a restore of one database of a dump, or one collection of it, into
 * a database of the server. Refuses what cannot run at all; lists what is
 * left out.
 */
export function planRestore(
  namespaces: readonly DumpNamespace[],
  others: readonly { name: string; reason: RestoreLeftOutReason }[],
  request: Pick<
    RestorePreviewRequest,
    'sourceDatabase' | 'database' | 'collection' | 'replace' | 'mode'
  >,
  target: RestoreTargetListing,
): RestorePlan {
  const { database, collection, replace, mode } = request;
  if (SYSTEM_DATABASES.includes(database)) {
    throw new UserFacingError('INVALID_REQUEST', 'Nothing can be restored into a system database.');
  }

  const leftOut: RestorePlan['leftOut'] = [];
  let leftOutCount = 0;
  const leave = (name: string, reason: RestoreLeftOutReason) => {
    leftOutCount += 1;
    if (leftOut.length < MAX_RESTORE_LEFT_OUT) leftOut.push({ name, reason });
  };
  for (const { name, reason } of others) leave(name, reason);

  const databases = [...new Set(namespaces.map((namespace) => namespace.database))];
  for (const namespace of namespaces) {
    if (SYSTEM_DATABASES.includes(namespace.database)) {
      leave(`${namespace.database}.${namespace.collection}`, 'systemDatabase');
    }
  }
  const restorable = restorableDatabases(namespaces);
  const sourceDatabase = request.sourceDatabase ?? (restorable.length === 1 ? restorable[0] : null);
  if (sourceDatabase === null || sourceDatabase === undefined) {
    throw new UserFacingError(
      'INVALID_REQUEST',
      restorable.length === 0
        ? 'This dump holds no database that can be restored.'
        : 'This dump holds more than one database. Choose one.',
    );
  }
  if (!restorable.includes(sourceDatabase)) {
    throw new UserFacingError('INVALID_REQUEST', 'This dump does not hold that database.');
  }

  const inSource = namespaces.filter((namespace) => namespace.database === sourceDatabase);
  // Buckets belong to a time-series collection of the dump, and come with it.
  const buckets = new Set(
    inSource.flatMap(({ data, collection: name }) =>
      data !== null && data !== name && data === `${BUCKETS_PREFIX}${name}` ? [data] : [],
    ),
  );
  const chosen = inSource.filter(
    ({ collection: name }) => collection === null || name === collection,
  );
  if (collection !== null && chosen.length === 0) {
    throw new UserFacingError('INVALID_REQUEST', 'This dump does not hold that collection.');
  }

  const existing = new Map(target.collections.map(({ name, type }) => [name, type]));
  const items: RestoreItem[] = [];
  const seen = new Set<string>();
  for (const namespace of chosen) {
    const name = namespace.collection;
    if (isSystem(name)) {
      if (!buckets.has(name)) leave(name, 'systemCollection');
      continue;
    }
    if (!fitsName(database, name) || RESTORE_STAGING_PATTERN.test(name)) {
      leave(name, 'badName');
      continue;
    }
    if (seen.has(name)) {
      leave(name, 'duplicate');
      continue;
    }
    seen.add(name);
    const described = describe(namespace);
    if (typeof described === 'string') {
      leave(name, described);
      continue;
    }
    const { type, options, specs, notes, viewOn } = described;
    const targetType = existing.get(name) ?? null;
    const { action, clash } = actionFor(type, targetType, replace);
    if (clash) notes.add('typeClash');
    if (type === 'timeseries' && action === 'replace') notes.add('dropsFirst');
    const reads = action !== 'keep' && namespace.data !== null;
    items.push({
      name,
      type,
      action,
      exists: targetType !== null,
      bytes: namespace.bytes,
      indexes: specs.length,
      notes: [...notes],
      viewOn,
      options,
      specs,
      targetType,
      section: reads
        ? { database: sourceDatabase, collection: namespace.data ?? name, file: namespace.file }
        : null,
    });
  }

  if (items.length === 0) {
    throw new UserFacingError('INVALID_REQUEST', 'Nothing in this dump can be restored.');
  }
  const replaces = items.some(({ action }) => action === 'replace');
  // Replace and merge change stored documents of the collections that are added to.
  const changesStored =
    (mode === 'replace' || mode === 'merge') && items.some(({ action }) => action === 'add');
  if (replaces && target.sharded) {
    throw new UserFacingError(
      'INVALID_REQUEST',
      'Replacing collections is not yet supported on a sharded cluster. Restore into a new database, or add to the collections.',
    );
  }
  const sections: RestoreSection[] = [];
  const sectionItems: number[] = [];
  items.forEach(({ section }, index) => {
    if (!section) return;
    sections.push(section);
    sectionItems.push(index);
  });
  return {
    databases,
    sourceDatabase,
    items,
    leftOut,
    leftOutCount,
    leftovers: target.collections
      .filter(({ name }) => RESTORE_STAGING_PATTERN.test(name))
      .map(({ name }) => name),
    needsConfirmation: replaces || changesStored,
    confirmationName: collection ?? database,
    sections,
    sectionItems,
  };
}

/** The plan's collections as the preview shows them. */
export const previewedCollections = (plan: RestorePlan): RestoreCollection[] =>
  plan.items.map(({ name, type, action, exists, bytes, indexes, notes, viewOn }) => ({
    name,
    type,
    action,
    exists,
    bytes,
    indexes,
    notes,
    viewOn,
  }));
