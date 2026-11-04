// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BSON,
  type AnyBulkWriteOperation,
  type BulkWriteResult,
  type ClientSession,
  type Collection,
  type Document,
  type ModifyResult,
  type MongoClient,
  type UpdateResult,
} from 'mongodb';
import type { ScriptStatement, ScriptValue, WriteOperation } from '@burrowly/core';
import {
  BULK_SAMPLE_SIZE,
  SCRIPT_WRITE_MAX_IDS,
  type ScriptWritePreviewResponse,
  type ScriptWriteRunResponse,
} from '@burrowly/shared';
import { numericCode, queryRejection, toBrowseError } from '../browse/browse-errors';
import { mentionsWhere, PRESERVE_TYPES } from '../browse/browse-service';
import { UserFacingError } from '../ipc/user-facing-error';
import { driverValue, filterOf, maxTimeOf, optionsOf } from '../script/script-values';
import { toWriteError } from './write-errors';

/*
 * Script-mode writes (`insertMany(…)`, `drop()`, …): what each would do,
 * and running it once confirmed. Main has parsed the statement again;
 * each operation maps here to one fixed function, never looked up by
 * name. WriteService keeps the preview, checks read-only before anything
 * is sent, and runs these under its cancel path; this module never logs.
 */

/** Server-side limits: a single-document write, and one that may reach many documents. */
export interface WriteLimits {
  single: number;
  many: number;
  /** An index build (an hour by default). */
  index: number;
}

/** A write as previewed: exactly what runs once confirmed. */
export interface ScriptWritePlan {
  operation: WriteOperation;
  statement: ScriptStatement;
  database: string;
  /** The collection it writes to; absent for a database's own writes. */
  collection?: string;
  maxTimeMS: number;
  confirm: ScriptWritePreviewResponse['confirm'];
  /** For index drops, hides and shows: the indexes found by the preview, by name, which are what run. */
  indexes?: string[];
}

export interface ScriptWritePreview {
  plan: ScriptWritePlan;
  response: Omit<ScriptWritePreviewResponse, 'previewId'>;
}

/** The server's code for an operation stopped by killOp. */
const INTERRUPTED = 11601;
/** Counting what a filter matches gives up after this long; the count is then unknown. */
const COUNT_MAX_TIME_MS = 5_000;

/** Options each write passes on, read each in its fixed way. */
const UPDATE_OPTIONS = [
  'upsert',
  'arrayFilters',
  'collation',
  'hint',
  'let',
  'bypassDocumentValidation',
];
const REPLACE_OPTIONS = ['upsert', 'collation', 'hint', 'let', 'bypassDocumentValidation'];
const DELETE_OPTIONS = ['collation', 'hint', 'let'];
/** What a preview counts and samples with, so it matches what the write will. */
const MATCH_OPTIONS = ['collation', 'hint'];
const FIND_AND_DELETE_OPTIONS = ['projection', 'sort', 'collation', 'hint', 'let'];
const FIND_AND_REPLACE_OPTIONS = [
  ...FIND_AND_DELETE_OPTIONS,
  'upsert',
  'returnDocument',
  'bypassDocumentValidation',
];
const FIND_AND_UPDATE_OPTIONS = [...FIND_AND_REPLACE_OPTIONS, 'arrayFilters'];
/** The `updateMany` and `deleteMany` of a bulkWrite counted for its preview; past this, it is confirmed by name. */
const BULK_COUNTED = 20;
/** Options that describe an index, passed with its keys. */
const INDEX_SPEC_OPTIONS = [
  'name',
  'unique',
  'sparse',
  'hidden',
  'expireAfterSeconds',
  'partialFilterExpression',
  'collation',
  'wildcardProjection',
  'weights',
  'default_language',
  'language_override',
  'textIndexVersion',
  '2dsphereIndexVersion',
  'bits',
  'min',
  'max',
  'storageEngine',
];
/** The server's code for a collection that does not exist. */
const NAMESPACE_NOT_FOUND = 26;

/** The operations a bulkWrite may hold, in the order a preview lists them. */
const BULK_KINDS = [
  'insertOne',
  'updateOne',
  'updateMany',
  'replaceOne',
  'deleteOne',
  'deleteMany',
] as const;

const canonical = (value: unknown): string => BSON.EJSON.stringify(value, { relaxed: false });

/** An update: a document of operators, or a pipeline. */
function updateArg(statement: ScriptStatement): Document | Document[] {
  const value = statement.args.update;
  if (!value) throw new UserFacingError('INVALID_QUERY', 'The update is missing.');
  return driverValue('update', value) as Document | Document[];
}

/** A summary of a write that counts no documents, such as an index change. */
function nothingCounted(
  operation: WriteOperation,
  target: ScriptWriteRunResponse['target'],
): ScriptWriteRunResponse {
  return { operation, target, counts: {}, ids: [], moreIds: false };
}

/** The options describing an index, as the driver takes them with its keys. */
function indexSpec(statement: ScriptStatement): Document {
  return optionsOf(statement, INDEX_SPEC_OPTIONS);
}

/** The name the server gives an index without one: `a_1_b_-1`. */
function defaultIndexName(keys: Document): string {
  const entries: [string, unknown][] =
    keys instanceof Map ? [...(keys as Map<string, unknown>).entries()] : Object.entries(keys);
  return entries.map(([field, kind]) => `${field}_${String(kind)}`).join('_');
}

/** The collection's indexes; none when it does not exist yet. */
async function listIndexes(
  client: MongoClient,
  database: string,
  collection: string,
  maxTimeMS: number,
): Promise<Document[]> {
  try {
    const reply = await client
      .db(database)
      .command({ listIndexes: collection, cursor: {}, maxTimeMS });
    const cursor = reply['cursor'] as { firstBatch?: Document[] } | undefined;
    return cursor?.firstBatch ?? [];
  } catch (error: unknown) {
    if (numericCode(error) === NAMESPACE_NOT_FOUND) return [];
    throw error;
  }
}

const relaxed = (value: unknown): string => BSON.EJSON.stringify(value, { relaxed: true });

/**
 * The indexes a drop, hide or show names, found among the collection's
 * by name or key pattern; refused before anything is sent when one does
 * not exist. `dropIndexes()` and `dropIndexes("*")` name every index but
 * `_id`.
 */
function indexesNamed(
  statement: ScriptStatement,
  operation: 'dropIndex' | 'dropIndexes' | 'hideIndex' | 'unhideIndex',
  existing: readonly Document[],
  collection: string,
): string[] {
  const value = statement.args[operation === 'dropIndexes' ? 'indexes' : 'index'];
  const wanted: unknown = value ? driverValue('index', value) : '*';
  const all = existing.map((index) => String(index['name'])).filter((name) => name !== '_id_');
  if (wanted === '*') {
    if (all.length === 0) {
      throw new UserFacingError('INVALID_QUERY', `${collection} has no indexes to drop but _id.`);
    }
    return all;
  }
  const find = (target: unknown): string => {
    const found = existing.find((index) =>
      typeof target === 'string'
        ? index['name'] === target
        : relaxed(index['key']) === relaxed(target),
    );
    if (!found) {
      throw new UserFacingError(
        'INVALID_QUERY',
        typeof target === 'string'
          ? `${collection} has no index named ${target}.`
          : `${collection} has no index with the key pattern ${relaxed(target)}.`,
      );
    }
    return String(found['name']);
  };
  return Array.isArray(wanted) ? wanted.map(find) : [find(wanted)];
}

/** A search index's name and definition: `("name", { … })` or `({ name, definition, type })`. */
function searchIndex(statement: ScriptStatement): {
  name: string;
  definition: Document;
  type?: string;
} {
  const named = statement.args.name;
  const definition = statement.args.definition;
  const given = named ? driverValue('name', named) : undefined;
  if (typeof given === 'string') {
    return {
      name: given,
      definition: definition ? (driverValue('definition', definition) as Document) : {},
    };
  }
  const description = (given ?? {}) as Document;
  const name: unknown = description['name'];
  const type: unknown = description['type'];
  return {
    name: typeof name === 'string' ? name : 'default',
    definition: (description['definition'] ?? {}) as Document,
    ...(typeof type === 'string' && { type }),
  };
}

/** Options of `db.createCollection`, sent as the `create` command's fields. */
const CREATE_COLLECTION_OPTIONS = [
  'capped',
  'size',
  'max',
  'validator',
  'validationLevel',
  'validationAction',
  'timeseries',
  'expireAfterSeconds',
  'clusteredIndex',
  'changeStreamPreAndPostImages',
  'collation',
  'storageEngine',
  'indexOptionDefaults',
];

/** A text argument. */
function stringArg(statement: ScriptStatement, name: 'name' | 'newName' | 'source'): string {
  const value = statement.args[name]?.value;
  if (value?.type !== 'string')
    throw new UserFacingError('INVALID_QUERY', `The ${name} is missing.`);
  return value.value;
}

/** A whole-number argument, as a JavaScript number. */
function countOf(value: ScriptValue | undefined): number {
  const bson = value?.value;
  return bson && 'value' in bson ? Number(bson.value) : 0;
}

/** An operation id: a number, or `"shard:number"` on a sharded cluster. */
function opidArg(statement: ScriptStatement): number | string {
  const value = statement.args.opid?.value;
  if (value?.type === 'string') return value.value;
  return countOf(statement.args.opid);
}

/** The collections of this name in the database (none or one). */
function listCollectionsNamed(
  client: MongoClient,
  database: string,
  name: string,
  maxTimeMS: number,
): Promise<Document[]> {
  return client.db(database).listCollections({ name }, { nameOnly: true, maxTimeMS }).toArray();
}

/**
 * What a running operation is, for killOp's preview: its kind and where it
 * runs, as `query on shop.orders`. Unknown when it cannot be seen (no right
 * to see others' operations) or has already ended. Shown, never logged.
 */
async function describeOperation(
  client: MongoClient,
  opid: number | string,
  maxTimeMS: number,
): Promise<string> {
  try {
    const [found] = await client
      .db('admin')
      .aggregate(
        [{ $currentOp: { allUsers: true, idleConnections: false } }, { $match: { opid } }],
        {
          maxTimeMS,
        },
      )
      .toArray();
    if (!found) return `operation ${String(opid)} (not running now)`;
    const kind = typeof found['op'] === 'string' ? found['op'] : 'operation';
    const where = typeof found['ns'] === 'string' && found['ns'] ? ` on ${found['ns']}` : '';
    return `${kind}${where} (${String(opid)})`;
  } catch {
    return `operation ${String(opid)}`;
  }
}

/** A document argument, as the driver takes it. */
function documentArg(
  statement: ScriptStatement,
  name: 'document' | 'replacement' | 'keys',
): Document {
  const value = statement.args[name];
  if (!value) throw new UserFacingError('INVALID_QUERY', `The ${name} is missing.`);
  return driverValue(name, value) as Document;
}

/** A list-of-documents argument, as the driver takes it. */
function documentsArg(statement: ScriptStatement, name: 'documents' | 'keys'): Document[] {
  const value = statement.args[name];
  if (!value) throw new UserFacingError('INVALID_QUERY', `The ${name} are missing.`);
  return driverValue(name, value) as Document[];
}

/** `{ w, j, wtimeout }` as the driver names them. */
function writeConcernOf(value: ScriptValue | undefined): Document | undefined {
  if (!value) return undefined;
  const concern = driverValue('writeConcern', value) as Document;
  const { wtimeout, ...rest } = concern;
  return wtimeout === undefined ? rest : { ...rest, wtimeoutMS: Number(wtimeout) };
}

/**
 * The statement's options for the driver: those named, read each in its
 * fixed way, and its write concern. Its `comment` is never sent: the run
 * carries Burrowly's own, which Stop finds it by.
 */
function writeOptions(statement: ScriptStatement, names: readonly string[]): Document {
  const concern = writeConcernOf(statement.options['writeConcern']);
  return { ...optionsOf(statement, names), ...(concern && { writeConcern: concern }) };
}

function ordered(statement: ScriptStatement): boolean {
  const value = statement.options['ordered']?.value;
  return !(value?.type === 'boolean' && !value.value);
}

/** The collection's documents from metadata; null when unknown. */
function totalOf(client: MongoClient, database: string, collection: string, maxTimeMS: number) {
  return client
    .db(database)
    .collection(collection)
    .estimatedDocumentCount({ maxTimeMS })
    .catch(() => null);
}

/** Confirming by typing the collection's name. */
const byCollectionName = (collection: string) =>
  ({ by: 'name', name: collection, of: 'collection' }) as const;

/** How many documents a filter matches; null when counting takes too long, or with $where. */
async function countMatches(
  target: Collection,
  filter: Document,
  options: Document,
): Promise<number | null> {
  try {
    return await target.countDocuments(filter, { ...options, maxTimeMS: COUNT_MAX_TIME_MS });
  } catch (error: unknown) {
    // Counting is an aggregation, where the server refuses $where.
    const whereRefused = queryRejection(error) !== undefined && mentionsWhere(filter);
    if (toBrowseError(error).code === 'TIMEOUT' || whereRefused) return null;
    throw error;
  }
}

function flag(statement: ScriptStatement, name: string): boolean {
  const value = statement.options[name]?.value;
  return value?.type === 'boolean' && value.value;
}

/** An update's or replacement's result, as the summary says it. */
function updated(result: UpdateResult): Pick<ScriptWriteRunResponse, 'counts' | 'ids' | 'moreIds'> {
  const { matchedCount, modifiedCount, upsertedCount, upsertedId } = result;
  return {
    counts: {
      matched: matchedCount,
      modified: modifiedCount,
      ...(upsertedCount > 0 && { upserted: upsertedCount }),
    },
    ...idList(upsertedId === null ? [] : [upsertedId]),
  };
}

/** A bulkWrite's result, as the summary says it. */
function bulkDone(
  result: BulkWriteResult,
): Pick<ScriptWriteRunResponse, 'counts' | 'ids' | 'moreIds'> {
  return {
    counts: {
      inserted: result.insertedCount,
      matched: result.matchedCount,
      modified: result.modifiedCount,
      deleted: result.deletedCount,
      upserted: result.upsertedCount,
    },
    ...idList([
      ...(Object.values(result.insertedIds) as unknown[]),
      ...(Object.values(result.upsertedIds) as unknown[]),
    ]),
  };
}

/** A bulkWrite's operations, as the driver takes them. */
function bulkOperations(statement: ScriptStatement): AnyBulkWriteOperation[] {
  const value = statement.args.operations;
  if (!value) throw new UserFacingError('INVALID_QUERY', 'The operations are missing.');
  return driverValue('operations', value) as AnyBulkWriteOperation[];
}

/** Asks a `findOneAnd…` for what it changed, not only the document. */
const WITH_METADATA = { includeResultMetadata: true } as const;

/**
 * What a `findOneAnd…` needs beyond the statement's options: BSON types
 * kept as read, and `returnNewDocument: true` (the
 * shell's older spelling) as `returnDocument: "after"`.
 */
function findAndModifyOptions(statement: ScriptStatement): Document {
  return {
    ...PRESERVE_TYPES,
    ...(flag(statement, 'returnNewDocument') && { returnDocument: 'after' }),
  };
}

/** A `findOneAnd…`'s result: what it changed, and the document it returned. */
function modified(
  result: ModifyResult,
  statement: ScriptStatement,
  kind: 'update' | 'delete',
): Pick<ScriptWriteRunResponse, 'counts' | 'ids' | 'moreIds' | 'returned'> {
  const { value, lastErrorObject } = result;
  const after =
    flag(statement, 'returnNewDocument') ||
    (statement.options['returnDocument']?.value.type === 'string' &&
      statement.options['returnDocument'].value.value === 'after');
  const returned = {
    document: value ? canonical(value) : null,
    when: kind === 'update' && after ? ('after' as const) : ('before' as const),
  };
  if (kind === 'delete') {
    return { counts: { deleted: value ? 1 : 0 }, ids: [], moreIds: false, returned };
  }
  const existed = lastErrorObject?.['updatedExisting'] === true;
  const upserted: unknown = lastErrorObject?.['upserted'];
  return {
    counts: {
      matched: existed ? 1 : 0,
      modified: existed ? 1 : 0,
      ...(upserted !== undefined && { upserted: 1 }),
    },
    ...idList(upserted === undefined ? [] : [upserted]),
    returned,
  };
}

/** Ids as the summary lists them: canonical Extended JSON, the first SCRIPT_WRITE_MAX_IDS. */
function idList(ids: readonly unknown[]): { ids: string[]; moreIds: boolean } {
  return {
    ids: ids.slice(0, SCRIPT_WRITE_MAX_IDS).map(canonical),
    moreIds: ids.length > SCRIPT_WRITE_MAX_IDS,
  };
}

/** What a write would do. Reads only: counts, sizes, a few documents. */
export async function previewScriptWrite({
  client,
  statement,
  operation,
  database,
  collection,
  limits,
}: {
  client: MongoClient;
  statement: ScriptStatement;
  operation: WriteOperation;
  database: string;
  collection: string;
  limits: WriteLimits;
}): Promise<ScriptWritePreview> {
  const click = { by: 'click' } as const;
  const plan = (maxTimeMS: number, confirm: ScriptWritePlan['confirm'] = click) => ({
    operation,
    statement,
    database,
    collection,
    maxTimeMS,
    confirm,
  });
  const target = { database, collection };
  switch (operation) {
    case 'insertOne': {
      const document = documentArg(statement, 'document');
      const total = await totalOf(client, database, collection, limits.single);
      return {
        plan: plan(limits.single),
        response: {
          operation,
          target,
          facts: [
            { fact: 'inserts', count: 1 },
            { fact: 'total', count: total },
          ],
          samples: [canonical(document)],
          notes: ['noUndo'],
          confirm: click,
        },
      };
    }
    case 'insertMany': {
      const documents = documentsArg(statement, 'documents');
      const total = await totalOf(client, database, collection, limits.single);
      return {
        plan: plan(limits.many),
        response: {
          operation,
          target,
          facts: [
            { fact: 'inserts', count: documents.length },
            { fact: 'total', count: total },
          ],
          samples: documents.slice(0, BULK_SAMPLE_SIZE).map(canonical),
          notes: [ordered(statement) ? 'ordered' : 'unordered', 'noUndo'],
          confirm: click,
        },
      };
    }
    case 'updateOne':
    case 'replaceOne':
    case 'deleteOne':
    case 'findOneAndUpdate':
    case 'findOneAndReplace':
    case 'findOneAndDelete':
    case 'updateMany':
    case 'deleteMany': {
      const one = operation !== 'updateMany' && operation !== 'deleteMany';
      const filter = filterOf(statement);
      const coll = client.db(database).collection(collection);
      const matching = optionsOf(statement, MATCH_OPTIONS);
      const sort = one ? optionsOf(statement, ['sort']) : {};
      const [matches, total, samples] = await Promise.all([
        countMatches(coll, filter, { ...matching, ...(one && { limit: 1 }) }),
        totalOf(client, database, collection, limits.single),
        coll
          .find(filter, {
            ...PRESERVE_TYPES,
            ...matching,
            ...sort,
            limit: one ? 1 : BULK_SAMPLE_SIZE,
            maxTimeMS: limits.single,
          })
          .toArray(),
      ]);
      // A change to every document, or to an unknown number of them, is confirmed by name.
      const everyDocument =
        !one &&
        (Object.keys(filter).length === 0 ||
          matches === null ||
          (total !== null && matches >= total));
      const confirm = everyDocument ? byCollectionName(collection) : click;
      // findOneAnd… may say how long it may take; never longer than a single write's limit.
      const maxTimeMS = !one
        ? limits.many
        : operation.startsWith('findOneAnd')
          ? maxTimeOf(statement, limits.single)
          : limits.single;
      return {
        plan: plan(maxTimeMS, confirm),
        response: {
          operation,
          target,
          facts: [
            { fact: one ? 'matchesFirst' : 'matches', count: matches },
            { fact: 'total', count: total },
            ...(flag(statement, 'upsert') ? [{ fact: 'mayInsert' as const }] : []),
          ],
          samples: samples.map(canonical),
          notes: [...(everyDocument ? (['everyDocument'] as const) : []), 'noUndo'],
          confirm,
        },
      };
    }
    case 'bulkWrite': {
      const operations = bulkOperations(statement);
      const coll = client.db(database).collection(collection);
      const total = await totalOf(client, database, collection, limits.single);
      // Writes to many documents decide whether this is confirmed by name.
      const many = operations.flatMap((entry) => {
        const [kind, body] = Object.entries(entry)[0] ?? [];
        return kind === 'updateMany' || kind === 'deleteMany' ? [body as Document] : [];
      });
      let everyDocument = many.length > BULK_COUNTED;
      for (const body of everyDocument ? [] : many) {
        const filter = (body['filter'] ?? {}) as Document;
        const options: Document = {};
        const collation: unknown = body['collation'];
        const hint: unknown = body['hint'];
        if (collation !== undefined) options['collation'] = collation;
        if (hint !== undefined) options['hint'] = hint;
        const matches =
          Object.keys(filter).length === 0 ? null : await countMatches(coll, filter, options);
        if (matches === null || (total !== null && matches >= total)) {
          everyDocument = true;
          break;
        }
      }
      const confirm = everyDocument ? byCollectionName(collection) : click;
      return {
        plan: plan(limits.many, confirm),
        response: {
          operation,
          target,
          facts: [
            ...BULK_KINDS.flatMap((kind) => {
              const count = operations.filter((entry) => kind in entry).length;
              return count > 0 ? [{ fact: 'operations' as const, name: kind, count }] : [];
            }),
            { fact: 'total', count: total },
          ],
          samples: [],
          notes: [
            ordered(statement) ? 'ordered' : 'unordered',
            ...(everyDocument ? (['everyDocument'] as const) : []),
            'noUndo',
          ],
          confirm,
        },
      };
    }
    case 'createIndex':
    case 'createIndexes': {
      const keys =
        operation === 'createIndex'
          ? [documentArg(statement, 'keys')]
          : documentsArg(statement, 'keys');
      const named = statement.options['name'];
      const names = keys.map((key) =>
        named?.value.type === 'string' ? named.value.value : defaultIndexName(key),
      );
      const [existing, total] = await Promise.all([
        listIndexes(client, database, collection, limits.single),
        totalOf(client, database, collection, limits.single),
      ]);
      return {
        plan: plan(limits.index),
        response: {
          operation,
          target,
          facts: [
            ...names.flatMap((name) => [
              { fact: 'createsIndex' as const, name },
              ...(existing.some((index) => index['name'] === name)
                ? [{ fact: 'indexExists' as const, name }]
                : []),
            ]),
            { fact: 'total', count: total },
          ],
          samples: [],
          notes: ['indexBuild'],
          confirm: click,
        },
      };
    }
    case 'dropIndex':
    case 'dropIndexes':
    case 'hideIndex':
    case 'unhideIndex': {
      const existing = await listIndexes(client, database, collection, limits.single);
      const names = indexesNamed(statement, operation, existing, collection);
      const fact =
        operation === 'hideIndex'
          ? ('hidesIndex' as const)
          : operation === 'unhideIndex'
            ? ('unhidesIndex' as const)
            : ('dropsIndex' as const);
      const drops = fact === 'dropsIndex';
      return {
        plan: { ...plan(limits.single), indexes: names },
        response: {
          operation,
          target,
          facts: names.map((name) => ({ fact, name })),
          samples: [],
          notes: drops ? ['noUndo'] : [],
          confirm: click,
        },
      };
    }
    case 'createSearchIndex':
    case 'updateSearchIndex':
    case 'dropSearchIndex': {
      const fact =
        operation === 'createSearchIndex'
          ? ('createsSearchIndex' as const)
          : operation === 'updateSearchIndex'
            ? ('updatesSearchIndex' as const)
            : ('dropsSearchIndex' as const);
      return {
        plan: plan(limits.single),
        response: {
          operation,
          target,
          facts: [{ fact, name: searchIndex(statement).name }],
          samples: [],
          notes: ['searchAsync', ...(fact === 'dropsSearchIndex' ? (['noUndo'] as const) : [])],
          confirm: click,
        },
      };
    }
    case 'renameCollection': {
      const newName = stringArg(statement, 'newName');
      const dropTarget = statement.args.dropTarget?.value;
      const drops = dropTarget?.type === 'boolean' && dropTarget.value;
      const [existing] = await listCollectionsNamed(client, database, newName, limits.single);
      const targetCount = existing ? await totalOf(client, database, newName, limits.single) : null;
      return {
        plan: plan(limits.single, existing && drops ? byCollectionName(newName) : click),
        response: {
          operation,
          target,
          facts: [
            { fact: 'renamesTo', name: newName },
            ...(existing
              ? [
                  drops
                    ? { fact: 'dropsTarget' as const, name: newName, count: targetCount }
                    : { fact: 'collectionExists' as const, name: newName },
                ]
              : []),
          ],
          samples: [],
          notes: existing && drops ? ['noUndo'] : [],
          confirm: existing && drops ? byCollectionName(newName) : click,
        },
      };
    }
    case 'validate':
      return {
        plan: plan(limits.many),
        response: {
          operation,
          target,
          facts: [{ fact: 'validates', name: collection }],
          samples: [],
          notes: ['locks'],
          confirm: click,
        },
      };
    case 'drop': {
      const total = await totalOf(client, database, collection, limits.single);
      return {
        plan: plan(limits.single, byCollectionName(collection)),
        response: {
          operation,
          target,
          facts: [
            { fact: 'dropsCollection', name: collection },
            { fact: 'total', count: total },
          ],
          samples: [],
          notes: ['noUndo'],
          confirm: byCollectionName(collection),
        },
      };
    }
    case 'db.createCollection':
    case 'db.createView': {
      const name = stringArg(statement, 'name');
      const [existing] = await listCollectionsNamed(client, database, name, limits.single);
      const view = operation === 'db.createView';
      return {
        plan: plan(limits.single),
        response: {
          operation,
          target: { database, collection: name },
          facts: [
            { fact: view ? 'createsView' : 'createsCollection', name },
            ...(view ? [{ fact: 'viewOn' as const, name: stringArg(statement, 'source') }] : []),
            ...(existing ? [{ fact: 'collectionExists' as const, name }] : []),
          ],
          samples: [],
          notes: [],
          confirm: click,
        },
      };
    }
    case 'db.setProfilingLevel': {
      // `profile: -1` only reads the level.
      const current = await client
        .db(database)
        .command({ profile: -1, maxTimeMS: limits.single })
        .then((reply) => Number(reply['was']))
        .catch(() => null);
      return {
        plan: plan(limits.single),
        response: {
          operation,
          target: { database },
          facts: [
            { fact: 'profilingFrom', count: current },
            { fact: 'profilingTo', count: countOf(statement.args.level) },
          ],
          samples: [],
          notes: [],
          confirm: click,
        },
      };
    }
    case 'db.killOp': {
      const opid = opidArg(statement);
      return {
        plan: plan(limits.single),
        response: {
          operation,
          target: { database },
          facts: [{ fact: 'killsOp', name: await describeOperation(client, opid, limits.single) }],
          samples: [],
          notes: ['noUndo'],
          confirm: click,
        },
      };
    }
    case 'db.dropDatabase': {
      const collections = await client
        .db(database)
        .listCollections({}, { nameOnly: true, maxTimeMS: limits.single })
        .toArray()
        .then((listed) => listed.length)
        .catch(() => null);
      const confirm = { by: 'name', name: database, of: 'database' } as const;
      return {
        plan: plan(limits.single, confirm),
        response: {
          operation,
          target: { database },
          facts: [
            { fact: 'dropsDatabase', name: database },
            { fact: 'collections', count: collections },
          ],
          samples: [],
          notes: ['noUndo'],
          confirm,
        },
      };
    }
  }
}

/** Runs a previewed write, tagged with `comment` so that Stop can find it. */
/** The writes that run in a session; each passes `options()`, which carries it. */
const SESSION_WRITES: ReadonlySet<WriteOperation> = new Set<WriteOperation>([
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
]);

export async function runScriptWrite(
  plan: ScriptWritePlan,
  client: MongoClient,
  comment: string,
  /** The shell's session: only the writes a transaction can hold run in one. */
  session?: ClientSession,
): Promise<ScriptWriteRunResponse> {
  const { statement, operation, database, maxTimeMS } = plan;
  if (session && !SESSION_WRITES.has(operation)) {
    throw new UserFacingError(
      'INVALID_QUERY',
      'In a session, the shell runs only inserts, updates, replaces, deletes, findOneAnd… and bulkWrite. Run this write without the session.',
    );
  }
  const target = {
    database,
    ...(plan.collection !== undefined && { collection: plan.collection }),
  };
  const collection = () => client.db(database).collection(plan.collection ?? '');
  const options = (names: readonly string[]) => ({
    ...writeOptions(statement, names),
    maxTimeMS,
    comment,
    ...(session && { session }),
  });
  switch (operation) {
    case 'insertOne': {
      const { insertedId } = await collection().insertOne(
        documentArg(statement, 'document'),
        options(['bypassDocumentValidation']),
      );
      return { operation, target, counts: { inserted: 1 }, ...idList([insertedId]) };
    }
    case 'insertMany': {
      const documents = documentsArg(statement, 'documents');
      try {
        const { insertedCount, insertedIds } = await collection().insertMany(
          documents,
          options(['bypassDocumentValidation', 'ordered']),
        );
        return {
          operation,
          target,
          counts: { inserted: insertedCount },
          ...idList(Object.values(insertedIds)),
        };
      } catch (error: unknown) {
        throw insertedSoFar(error, documents.length, ordered(statement));
      }
    }
    case 'updateOne': {
      const result = await collection().updateOne(
        filterOf(statement),
        updateArg(statement),
        options([...UPDATE_OPTIONS, 'sort']),
      );
      return { operation, target, ...updated(result) };
    }
    case 'updateMany': {
      const result = await collection().updateMany(
        filterOf(statement),
        updateArg(statement),
        options(UPDATE_OPTIONS),
      );
      return { operation, target, ...updated(result) };
    }
    case 'replaceOne': {
      const result = await collection().replaceOne(
        filterOf(statement),
        documentArg(statement, 'replacement'),
        options([...REPLACE_OPTIONS, 'sort']),
      );
      return { operation, target, ...updated(result) };
    }
    case 'deleteOne': {
      const { deletedCount } = await collection().deleteOne(
        filterOf(statement),
        options(DELETE_OPTIONS),
      );
      return { operation, target, counts: { deleted: deletedCount }, ids: [], moreIds: false };
    }
    case 'deleteMany': {
      const { deletedCount } = await collection().deleteMany(
        filterOf(statement),
        options(DELETE_OPTIONS),
      );
      return { operation, target, counts: { deleted: deletedCount }, ids: [], moreIds: false };
    }
    case 'findOneAndUpdate': {
      const result = await collection().findOneAndUpdate(
        filterOf(statement),
        updateArg(statement),
        {
          ...options(FIND_AND_UPDATE_OPTIONS),
          ...findAndModifyOptions(statement),
          ...WITH_METADATA,
        },
      );
      return { operation, target, ...modified(result, statement, 'update') };
    }
    case 'findOneAndReplace': {
      const result = await collection().findOneAndReplace(
        filterOf(statement),
        documentArg(statement, 'replacement'),
        {
          ...options(FIND_AND_REPLACE_OPTIONS),
          ...findAndModifyOptions(statement),
          ...WITH_METADATA,
        },
      );
      return { operation, target, ...modified(result, statement, 'update') };
    }
    case 'findOneAndDelete': {
      const result = await collection().findOneAndDelete(filterOf(statement), {
        ...options(FIND_AND_DELETE_OPTIONS),
        ...findAndModifyOptions(statement),
        ...WITH_METADATA,
      });
      return { operation, target, ...modified(result, statement, 'delete') };
    }
    case 'bulkWrite': {
      const operations = bulkOperations(statement);
      try {
        const result = await collection().bulkWrite(
          operations,
          options(['ordered', 'bypassDocumentValidation', 'let']),
        );
        return { operation, target, ...bulkDone(result) };
      } catch (error: unknown) {
        throw bulkSoFar(error, operations.length, ordered(statement));
      }
    }
    case 'createIndex':
    case 'createIndexes': {
      const spec = indexSpec(statement);
      const keys =
        operation === 'createIndex'
          ? [documentArg(statement, 'keys')]
          : documentsArg(statement, 'keys');
      const indexes = keys.map((key) => ({
        key,
        name: typeof spec['name'] === 'string' ? spec['name'] : defaultIndexName(key),
        ...spec,
      }));
      const concern = writeConcernOf(statement.options['writeConcern']);
      // Written out as a command: the driver's helper would not send the comment Stop finds it by.
      await client.db(database).command({
        createIndexes: plan.collection,
        indexes,
        maxTimeMS,
        comment,
        ...(concern && { writeConcern: concern }),
      });
      return {
        ...nothingCounted(operation, target),
        indexes: indexes.map(({ name }) => ({ name, change: 'created' as const })),
      };
    }
    case 'dropIndex':
    case 'dropIndexes': {
      // Exactly the indexes the preview found, by name: never one made since.
      const names = plan.indexes ?? [];
      const concern = writeConcernOf(statement.options['writeConcern']);
      await client.db(database).command({
        dropIndexes: plan.collection,
        index: names.length === 1 ? names[0] : names,
        maxTimeMS,
        comment,
        ...(concern && { writeConcern: concern }),
      });
      return {
        ...nothingCounted(operation, target),
        indexes: names.map((name) => ({ name, change: 'dropped' as const })),
      };
    }
    case 'hideIndex':
    case 'unhideIndex': {
      const hidden = operation === 'hideIndex';
      const [name = ''] = plan.indexes ?? [];
      await client.db(database).command({
        collMod: plan.collection,
        index: { name, hidden },
        comment,
      });
      return {
        ...nothingCounted(operation, target),
        indexes: [{ name, change: hidden ? 'hidden' : 'unhidden' }],
      };
    }
    case 'createSearchIndex': {
      const name = await collection().createSearchIndex(searchIndex(statement));
      return { ...nothingCounted(operation, target), indexes: [{ name, change: 'created' }] };
    }
    case 'updateSearchIndex': {
      const { name, definition } = searchIndex(statement);
      await collection().updateSearchIndex(name, definition);
      return { ...nothingCounted(operation, target), indexes: [{ name, change: 'updated' }] };
    }
    case 'dropSearchIndex': {
      const { name } = searchIndex(statement);
      await collection().dropSearchIndex(name);
      return { ...nothingCounted(operation, target), indexes: [{ name, change: 'dropped' }] };
    }
    case 'renameCollection': {
      const newName = stringArg(statement, 'newName');
      const dropTarget = statement.args.dropTarget?.value;
      const concern = writeConcernOf(statement.options['writeConcern']);
      await client.db('admin').command({
        renameCollection: `${database}.${plan.collection ?? ''}`,
        to: `${database}.${newName}`,
        dropTarget: dropTarget?.type === 'boolean' && dropTarget.value,
        comment,
        ...(concern && { writeConcern: concern }),
      });
      return {
        ...nothingCounted(operation, target),
        objects: [
          { kind: 'collection', name: plan.collection ?? '', change: 'renamed', to: newName },
        ],
      };
    }
    case 'validate': {
      const flags = optionsOf(statement, ['full', 'metadata', 'checkBSONConformance']);
      const reply = await client
        .db(database)
        .command({ validate: plan.collection, ...flags, comment }, PRESERVE_TYPES);
      const { ok: _ok, $clusterTime: _time, operationTime: _operation, ...report } = reply;
      return {
        ...nothingCounted(operation, target),
        report: { valid: reply['valid'] === true, document: canonical(report) },
      };
    }
    case 'drop': {
      const concern = writeConcernOf(statement.options['writeConcern']);
      await client.db(database).command({
        drop: plan.collection,
        comment,
        ...(concern && { writeConcern: concern }),
      });
      return {
        ...nothingCounted(operation, target),
        objects: [{ kind: 'collection', name: plan.collection ?? '', change: 'dropped' }],
      };
    }
    case 'db.createCollection': {
      const name = stringArg(statement, 'name');
      const concern = writeConcernOf(statement.options['writeConcern']);
      const settings = optionsOf(statement, CREATE_COLLECTION_OPTIONS);
      await client.db(database).command({
        create: name,
        ...settings,
        comment,
        ...(concern && { writeConcern: concern }),
      });
      return {
        ...nothingCounted(operation, { database, collection: name }),
        objects: [{ kind: 'collection', name, change: 'created' }],
      };
    }
    case 'db.createView': {
      const name = stringArg(statement, 'name');
      const pipeline = statement.args.pipeline;
      const concern = writeConcernOf(statement.options['writeConcern']);
      await client.db(database).command({
        create: name,
        viewOn: stringArg(statement, 'source'),
        pipeline: pipeline ? (driverValue('pipeline', pipeline) as Document[]) : [],
        ...optionsOf(statement, ['collation']),
        comment,
        ...(concern && { writeConcern: concern }),
      });
      return {
        ...nothingCounted(operation, { database, collection: name }),
        objects: [{ kind: 'view', name, change: 'created' }],
      };
    }
    case 'db.setProfilingLevel': {
      const now = countOf(statement.args.level);
      const settings = optionsOf(statement, ['slowms', 'sampleRate', 'filter']);
      const reply = await client.db(database).command({ profile: now, ...settings, comment });
      const was = Number(reply['was']);
      return {
        ...nothingCounted(operation, { database }),
        profiling: { was: Number.isInteger(was) ? was : null, now },
      };
    }
    case 'db.killOp': {
      const opid = opidArg(statement);
      await client.db('admin').command({ killOp: 1, op: opid, comment });
      return {
        ...nothingCounted(operation, { database }),
        objects: [{ kind: 'operation', name: String(opid), change: 'killed' }],
      };
    }
    case 'db.dropDatabase': {
      const concern = writeConcernOf(statement.options['writeConcern']);
      await client.db(database).command({
        dropDatabase: 1,
        comment,
        ...(concern && { writeConcern: concern }),
      });
      return {
        ...nothingCounted(operation, { database }),
        objects: [{ kind: 'database', name: database, change: 'dropped' }],
      };
    }
  }
}

/**
 * A bulkWrite that failed part way: what it did before. In order, it
 * stopped at the first error; otherwise it carried on, and says how many
 * operations failed.
 */
function bulkSoFar(error: unknown, total: number, inOrder: boolean): unknown {
  if (!(error instanceof Error) || error.name !== 'MongoBulkWriteError') return error;
  if (numericCode(error) === INTERRUPTED) return error;
  const { result, writeErrors } = error as { result?: BulkWriteResult; writeErrors?: unknown };
  const failed = Array.isArray(writeErrors) ? writeErrors.length : 1;
  const done = result ? bulkDone(result).counts : {};
  const parts = Object.entries(done)
    .filter(([, count]) => count > 0)
    .map(([name, count]) => `${name} ${count}`);
  const what =
    parts.length > 0 ? `Done before the error: ${parts.join(', ')}.` : 'Nothing was done.';
  const why = toWriteError(error).message;
  return new UserFacingError(
    'WRITE_REFUSED',
    inOrder
      ? `Stopped at an error among ${total} operations; what was done before it stays. ${what} ${why}`
      : `${failed} of ${total} operations failed; the others ran. ${what} ${why}`,
  );
}

/**
 * An insertMany that failed part way: how many documents went in. In
 * order, it stopped at the first error; otherwise it carried on, and says
 * how many failed. The first error is explained as any refused write is.
 */
function insertedSoFar(error: unknown, total: number, inOrder: boolean): unknown {
  if (!(error instanceof Error) || error.name !== 'MongoBulkWriteError') return error;
  if (numericCode(error) === INTERRUPTED) return error;
  const { insertedCount = 0, writeErrors } = error as {
    insertedCount?: number;
    writeErrors?: unknown;
  };
  const failed = Array.isArray(writeErrors) ? writeErrors.length : 1;
  const why = toWriteError(error).message;
  const done = `Inserted ${insertedCount} of ${total} documents`;
  return new UserFacingError(
    'WRITE_REFUSED',
    inOrder
      ? `${done}, then stopped at an error; those inserted stay. ${why}`
      : `${done}; ${failed} could not be inserted. ${why}`,
  );
}

/**
 * A write that was stopped or ran out of time: what it did before then
 * stays done, and the message says so.
 */
export function scriptWritePartial(error: unknown, plan: ScriptWritePlan): unknown {
  const code = error instanceof UserFacingError ? error.code : undefined;
  const stopped = code === 'CANCELLED' || numericCode(error) === INTERRUPTED;
  if (!stopped && code !== 'TIMEOUT') return error;
  const minutes = Math.round(plan.maxTimeMS / 60_000);
  const why = stopped
    ? 'Stopped.'
    : minutes >= 1
      ? `The write took longer than ${minutes} minute${minutes === 1 ? '' : 's'} and was stopped.`
      : 'The write took too long and was stopped.';
  return new UserFacingError(
    stopped ? 'CANCELLED' : 'TIMEOUT',
    `${why} What it did before then stays done; refresh to see it.`,
  );
}
