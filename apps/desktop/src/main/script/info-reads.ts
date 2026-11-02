// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, type Db, type Document, type MongoClient } from 'mongodb';
import type { BsonValue, ScriptStatement } from '@burrowly/core';
import type { ScriptRunResponse } from '@burrowly/shared';
import { aggregateRead } from '../aggregate/read-pipeline';
import { PRESERVE_TYPES } from '../browse/browse-service';
import { UserFacingError } from '../ipc/user-facing-error';
import { QueryValueError, toDriverDocument } from '../query/to-driver';
import { boundedList, countValue, optionsOf } from './script-values';

/*
 * Collection and database information for Script mode: indexes, sizes,
 * statistics, server status, current operations, users and roles. Every
 * one only reads, with a server-side limit, and can be cancelled. Users and
 * roles are never asked for with their credentials, and any credentials a
 * server returns anyway are removed before anything leaves main. Nothing
 * here is logged.
 */

export interface InfoRun {
  statement: ScriptStatement;
  client: MongoClient;
  db: Db;
  collection: string;
  signal: AbortSignal;
  maxTimeMS: number;
  listBudget: number;
}

const canonical = (value: unknown): string => BSON.EJSON.stringify(value, { relaxed: false });

function documents(items: readonly unknown[], budget: number): ScriptRunResponse {
  const { texts, truncated } = boundedList(items, budget);
  return { kind: 'documents', documents: texts, truncated, notices: [] };
}

const document = (value: Document | null): ScriptRunResponse => ({
  kind: 'document',
  document: value ? canonical(value) : null,
  notices: [],
});

const value = (text: string): ScriptRunResponse => ({ kind: 'value', value: text, notices: [] });

/** A driver document for a parsed one, saying which argument could not be sent. */
function driverDocument(name: string, value: BsonValue | undefined): Document {
  if (value?.type !== 'document') return {};
  try {
    return toDriverDocument(value);
  } catch (error: unknown) {
    if (!(error instanceof QueryValueError)) throw error;
    throw new UserFacingError(
      'INVALID_QUERY',
      `The ${name} holds a value the server cannot be sent (${error.valueType}).`,
    );
  }
}

/** A cursor command's first batch: the whole answer for the small lists read here. */
function firstBatch(reply: Document): Document[] {
  const cursor = reply['cursor'] as { firstBatch?: Document[] } | undefined;
  return cursor?.firstBatch ?? [];
}

const scaleOf = (statement: ScriptStatement): Document => optionsOf(statement, ['scale']);

// Collections

export async function getIndexes(run: InfoRun): Promise<ScriptRunResponse> {
  const reply = await run.db.command(
    { listIndexes: run.collection, maxTimeMS: run.maxTimeMS },
    { ...PRESERVE_TYPES, signal: run.signal },
  );
  return documents(firstBatch(reply), run.listBudget);
}

export async function getIndexKeys(run: InfoRun): Promise<ScriptRunResponse> {
  const reply = await run.db.command(
    { listIndexes: run.collection, maxTimeMS: run.maxTimeMS },
    { ...PRESERVE_TYPES, signal: run.signal },
  );
  return documents(
    firstBatch(reply).map((index) => index['key'] as Document),
    run.listBudget,
  );
}

/** Storage statistics, one entry per shard; read with `$collStats`. */
async function storageStats(run: InfoRun, scale: Document): Promise<Document[]> {
  const cursor = aggregateRead(
    run.db.collection(run.collection),
    [{ $collStats: { storageStats: scale } }],
    { maxTimeMS: run.maxTimeMS, signal: run.signal },
  );
  try {
    return (await cursor.toArray()) as Document[];
  } finally {
    await cursor.close().catch(() => undefined);
  }
}

/** The collection's statistics, as the shell's `stats()`: one document, or one per shard. */
export async function stats(run: InfoRun): Promise<ScriptRunResponse> {
  const entries = await storageStats(run, scaleOf(run.statement));
  const indexDetails = run.statement.options['indexDetails']?.value;
  const keepIndexDetails = indexDetails?.type === 'boolean' && indexDetails.value;
  const shaped = entries.map((entry) => {
    const storage = { ...(entry['storageStats'] as Document) };
    if (!keepIndexDetails) delete storage['indexDetails'];
    return {
      ns: entry['ns'] as unknown,
      ...(typeof entry['shard'] === 'string' && { shard: entry['shard'] }),
      ...storage,
    };
  });
  const [only] = shaped;
  return shaped.length === 1 && only ? document(only) : documents(shaped, run.listBudget);
}

/** One size from `stats()`, added up over shards. */
export async function size(
  run: InfoRun,
  which: 'dataSize' | 'storageSize' | 'totalIndexSize' | 'totalSize',
): Promise<ScriptRunResponse> {
  const entries = await storageStats(run, {});
  let total = 0;
  for (const entry of entries) {
    const storage = entry['storageStats'] as Record<string, unknown>;
    const field = (name: string) => Number(storage[name] ?? 0);
    total +=
      which === 'dataSize'
        ? field('size')
        : which === 'totalSize'
          ? field('storageSize') + field('totalIndexSize')
          : field(which);
  }
  return value(countValue(total));
}

export async function isCapped(run: InfoRun): Promise<ScriptRunResponse> {
  const [entry] = await run.db
    .listCollections({ name: run.collection }, { maxTimeMS: run.maxTimeMS, signal: run.signal })
    .toArray();
  if (!entry) throw new UserFacingError('NOT_FOUND', 'This collection does not exist.');
  const options = (entry as { options?: { capped?: unknown } }).options;
  return value(canonical(options?.capped === true));
}

export async function latencyStats(run: InfoRun): Promise<ScriptRunResponse> {
  const histograms = run.statement.options['histograms']?.value;
  const cursor = aggregateRead(
    run.db.collection(run.collection),
    [
      {
        $collStats: {
          latencyStats: { histograms: histograms?.type === 'boolean' && histograms.value },
        },
      },
    ],
    { ...PRESERVE_TYPES, maxTimeMS: run.maxTimeMS, signal: run.signal },
  );
  try {
    return documents(await cursor.toArray(), run.listBudget);
  } finally {
    await cursor.close().catch(() => undefined);
  }
}

/**
 * How a sharded collection's data spreads over its shards: per shard, its
 * data, documents and share of each; then the totals. A simpler table than
 * the shell's (no chunk counts). Refused for a collection that is not
 * sharded.
 */
export async function getShardDistribution(run: InfoRun): Promise<ScriptRunResponse> {
  const entries = await storageStats(run, {});
  if (!entries.some((entry) => entry['shard'])) {
    throw new UserFacingError('INVALID_QUERY', 'This collection is not sharded.');
  }
  const rows = entries.map((entry) => {
    const storage = entry['storageStats'] as Record<string, unknown>;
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
  return documents(
    [
      ...rows.map((row) => ({
        ...row,
        estimatedDataPercent: share(row.data, data),
        estimatedDocsPercent: share(row.docs, docs),
      })),
      { shard: '(total)', data, docs, shards: rows.length },
    ],
    run.listBudget,
  );
}

/** Atlas Search indexes (Atlas, or MongoDB 8 with mongot); the server refuses elsewhere. */
export async function getSearchIndexes(run: InfoRun): Promise<ScriptRunResponse> {
  const name = run.statement.args.name?.value;
  const cursor = aggregateRead(
    run.db.collection(run.collection),
    [{ $listSearchIndexes: name?.type === 'string' ? { name: name.value } : {} }],
    { ...PRESERVE_TYPES, maxTimeMS: run.maxTimeMS, signal: run.signal },
  );
  try {
    return documents(await cursor.toArray(), run.listBudget);
  } finally {
    await cursor.close().catch(() => undefined);
  }
}

// Databases

export async function getCollectionNames(run: InfoRun): Promise<ScriptRunResponse> {
  const listed = await run.db
    .listCollections(
      {},
      { nameOnly: true, authorizedCollections: true, maxTimeMS: run.maxTimeMS, signal: run.signal },
    )
    .toArray();
  const names = listed.map((entry) => entry.name).sort((a, b) => a.localeCompare(b));
  const { texts, truncated } = boundedList(names, run.listBudget);
  return { kind: 'values', values: texts, truncated, notices: [] };
}

export async function getCollectionInfos(run: InfoRun): Promise<ScriptRunResponse> {
  const { statement } = run;
  const listed = await run.db
    .listCollections(driverDocument('filter', statement.args.filter?.value), {
      ...PRESERVE_TYPES,
      ...optionsOf(statement, ['nameOnly', 'authorizedCollections']),
      maxTimeMS: run.maxTimeMS,
      signal: run.signal,
    })
    .toArray();
  return documents(listed, run.listBudget);
}

export async function databaseStats(run: InfoRun): Promise<ScriptRunResponse> {
  const reply = await run.db.command(
    {
      dbStats: 1,
      ...optionsOf(run.statement, ['scale', 'freeStorage']),
      maxTimeMS: run.maxTimeMS,
    },
    { ...PRESERVE_TYPES, signal: run.signal },
  );
  return document(withoutNoise(reply));
}

export async function version(run: InfoRun): Promise<ScriptRunResponse> {
  const reply = await run.client.db('admin').command({ buildInfo: 1 }, { signal: run.signal });
  return value(canonical(String(reply['version'] ?? '')));
}

/** The server's status, with sections switched on or off as the statement asks. */
export async function serverStatus(run: InfoRun): Promise<ScriptRunResponse> {
  const sections = run.statement.args.filter?.value;
  const toggles: Document = {};
  if (sections?.type === 'document') {
    for (const [name, toggle] of sections.fields) {
      if (toggle.type === 'boolean') toggles[name] = toggle.value;
      else if (toggle.type === 'int32' || toggle.type === 'int64' || toggle.type === 'double') {
        toggles[name] = Number(toggle.value);
      } else {
        throw new UserFacingError(
          'INVALID_QUERY',
          'Each serverStatus section is switched with 1 or 0, true or false.',
        );
      }
    }
  }
  const reply = await run.client
    .db('admin')
    .command({ serverStatus: 1, ...toggles }, { ...PRESERVE_TYPES, signal: run.signal });
  return document(withoutNoise(reply));
}

export async function hostInfo(run: InfoRun): Promise<ScriptRunResponse> {
  const reply = await run.client
    .db('admin')
    .command({ hostInfo: 1 }, { ...PRESERVE_TYPES, signal: run.signal });
  return document(withoutNoise(reply));
}

/**
 * Operations running on the server, read with `$currentOp` on admin.
 * `currentOp(true)` includes idle connections and system operations; a
 * document filters the operations (`$all` and `$ownOps` as in the shell).
 */
export async function currentOp(run: InfoRun): Promise<ScriptRunResponse> {
  const argument = run.statement.args.filter?.value;
  let all = argument?.type === 'boolean' && argument.value;
  let ownOps = false;
  const filterFields: [string, BsonValue][] = [];
  if (argument?.type === 'document') {
    for (const [key, field] of argument.fields) {
      if (key === '$all') all = field.type === 'boolean' && field.value;
      else if (key === '$ownOps') ownOps = field.type === 'boolean' && field.value;
      else filterFields.push([key, field]);
    }
  }
  const filter = driverDocument('filter', { type: 'document', fields: filterFields });
  const cursor = aggregateRead(
    run.client.db('admin'),
    [
      { $currentOp: { allUsers: !ownOps, idleConnections: all, idleSessions: all } },
      ...(filterFields.length > 0 ? [{ $match: filter }] : []),
    ],
    { ...PRESERVE_TYPES, maxTimeMS: run.maxTimeMS, signal: run.signal },
  );
  try {
    return documents(await cursor.toArray(), run.listBudget);
  } finally {
    await cursor.close().catch(() => undefined);
  }
}

/** Fields of user and role documents that must never leave main. */
const CREDENTIAL_FIELDS = ['credentials'];

function withoutCredentials(entry: Document): Document {
  const copy = { ...entry };
  for (const field of CREDENTIAL_FIELDS) delete copy[field];
  return copy;
}

/** Show options for users and roles. `showCredentials` is never among them. */
function showOptions(statement: ScriptStatement): Document {
  return optionsOf(statement, [
    'showCustomData',
    'showPrivileges',
    'showBuiltinRoles',
    'showAuthenticationRestrictions',
  ]);
}

export async function getUsers(run: InfoRun): Promise<ScriptRunResponse> {
  const { statement } = run;
  const filter = statement.options['filter'];
  const reply = await run.db.command(
    {
      usersInfo: 1,
      ...showOptions(statement),
      ...(filter && { filter: driverDocument('filter', filter.value) }),
    },
    { ...PRESERVE_TYPES, signal: run.signal },
  );
  const users = (reply['users'] as Document[] | undefined) ?? [];
  return documents(users.map(withoutCredentials), run.listBudget);
}

export async function getUser(run: InfoRun): Promise<ScriptRunResponse> {
  const name = run.statement.args.name?.value;
  if (name?.type !== 'string') {
    throw new UserFacingError('INVALID_QUERY', 'getUser needs the user’s name.');
  }
  const reply = await run.db.command(
    {
      usersInfo: { user: name.value, db: run.db.databaseName },
      ...showOptions(run.statement),
    },
    { ...PRESERVE_TYPES, signal: run.signal },
  );
  const [user] = (reply['users'] as Document[] | undefined) ?? [];
  return document(user ? withoutCredentials(user) : null);
}

export async function getRoles(run: InfoRun): Promise<ScriptRunResponse> {
  const reply = await run.db.command(
    { rolesInfo: 1, ...showOptions(run.statement) },
    { ...PRESERVE_TYPES, signal: run.signal },
  );
  const roles = (reply['roles'] as Document[] | undefined) ?? [];
  return documents(roles.map(withoutCredentials), run.listBudget);
}

export async function getRole(run: InfoRun): Promise<ScriptRunResponse> {
  const name = run.statement.args.name?.value;
  if (name?.type !== 'string') {
    throw new UserFacingError('INVALID_QUERY', 'getRole needs the role’s name.');
  }
  const reply = await run.db.command(
    { rolesInfo: { role: name.value, db: run.db.databaseName }, ...showOptions(run.statement) },
    { ...PRESERVE_TYPES, signal: run.signal },
  );
  const [role] = (reply['roles'] as Document[] | undefined) ?? [];
  return document(role ? withoutCredentials(role) : null);
}

/** Fields of a reply that are about the cluster, not the answer. */
function withoutNoise(reply: Document): Document {
  const copy = { ...reply };
  delete copy['$clusterTime'];
  delete copy['operationTime'];
  return copy;
}
