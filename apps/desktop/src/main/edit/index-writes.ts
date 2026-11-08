// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, type Document, type MongoClient } from 'mongodb';
import {
  checkIndexSpec,
  defaultIndexName,
  indexKeyValue,
  indexScriptText,
  parseQueryDocument,
  scriptCollectionText,
} from '@burrowly/core';
import type {
  IndexChange,
  IndexNote,
  IndexPreviewResponse,
  IndexRunResponse,
  IndexSpec,
} from '@burrowly/shared';
import { numericCode, serverMessage, toBrowseError } from '../browse/browse-errors';
import { UserFacingError } from '../ipc/user-facing-error';
import { position } from '../query/query-documents';
import { QueryValueError, toDriverDocument } from '../query/to-driver';
import { toWriteError } from './write-errors';

/*
 * The index dialog's changes: build, drop, hide, show and change a TTL. A
 * preview reads the collection's indexes and says what the change does;
 * the run sends exactly what was previewed, as commands written out here,
 * each with the run's comment so Stop can find a build and kill it. Drops,
 * hides and TTL changes name an index the preview found, never another.
 */

/** The server's code for a command a view does not support. */
const NOT_ON_VIEW = 166;
/** The server's code for a collection that does not exist. */
const NAMESPACE_NOT_FOUND = 26;

/** What a preview keeps for the run. */
export interface IndexPlan {
  database: string;
  collection: string;
  change: IndexChange;
  name: string;
  /** For a build: the index as the server takes it. */
  index?: Document;
  confirm: IndexPreviewResponse['confirm'];
}

export interface IndexPreview {
  plan: IndexPlan;
  response: Omit<IndexPreviewResponse, 'previewId'>;
}

/**
 * Index refusals (options that conflict, keys a collection cannot index)
 * say why in the server's words: they are about the index, not documents.
 */
export function toIndexError(error: unknown): UserFacingError {
  const mapped = toWriteError(error);
  const detail = numericCode(error) === undefined ? undefined : serverMessage(error);
  return mapped.code === 'DATABASE_ERROR' && detail
    ? new UserFacingError('WRITE_REFUSED', `The server refused this index change: ${detail}`)
    : mapped;
}

/** A literal document option, parsed here in main whatever the renderer checked. */
function documentOption(name: string, text: string | undefined): Document | undefined {
  const trimmed = text?.trim();
  if (!trimmed) return undefined;
  const parsed = parseQueryDocument(trimmed);
  if (!parsed.ok) {
    const { line, column } = position(trimmed, parsed.error.offset);
    throw new UserFacingError(
      'INVALID_QUERY',
      `The ${name} is not valid (line ${line}, column ${column}).`,
    );
  }
  try {
    return toDriverDocument(parsed.value);
  } catch (error: unknown) {
    if (!(error instanceof QueryValueError)) throw error;
    throw new UserFacingError(
      'INVALID_QUERY',
      `The ${name} holds a value the server cannot be sent (${error.valueType}).`,
    );
  }
}

/** The index as `createIndexes` takes it. Keys are a Map, so fields keep their order. */
export function indexDocument(spec: IndexSpec): Document {
  const problems = checkIndexSpec(spec);
  if (problems.length > 0) {
    throw new UserFacingError(
      'INVALID_QUERY',
      `The index is not valid (${problems.map(({ problem }) => problem).join(', ')}).`,
    );
  }
  const key = new Map(spec.keys.map(({ field, kind }) => [field, indexKeyValue(kind)] as const));
  const name = spec.name?.trim() || defaultIndexName(spec.keys);
  const partial = documentOption('partial filter', spec.partialFilterExpression);
  const collation = documentOption('collation', spec.collation);
  const projection = documentOption('wildcard projection', spec.wildcardProjection);
  const weights = documentOption('weights', spec.weights);
  const language = spec.defaultLanguage?.trim();
  return {
    key,
    name,
    ...(spec.unique && { unique: true }),
    ...(spec.sparse && { sparse: true }),
    ...(spec.hidden && { hidden: true }),
    ...(spec.expireAfterSeconds !== undefined && {
      expireAfterSeconds: spec.expireAfterSeconds,
    }),
    ...(partial && { partialFilterExpression: partial }),
    ...(collation && { collation }),
    ...(projection && { wildcardProjection: projection }),
    ...(weights && { weights }),
    ...(language && { default_language: language }),
  };
}

/** The collection's indexes; none when it does not exist yet. A view has none and is refused. */
async function indexesOf(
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
    const code = numericCode(error);
    if (code === NAMESPACE_NOT_FOUND) return [];
    if (code === NOT_ON_VIEW) {
      throw new UserFacingError('INVALID_QUERY', 'A view has no indexes of its own.');
    }
    throw toBrowseError(error);
  }
}

function named(existing: readonly Document[], name: string, collection: string): Document {
  const found = existing.find((index) => index['name'] === name);
  if (!found)
    throw new UserFacingError('INVALID_QUERY', `${collection} has no index named ${name}.`);
  return found;
}

const sameKeys = (a: unknown, b: unknown): boolean =>
  BSON.EJSON.stringify(a, { relaxed: true }) === BSON.EJSON.stringify(b, { relaxed: true });

/** A number the server sent as a number, Int32, Int64 or Double. */
function seconds(value: unknown): number | null {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object' && 'valueOf' in value) {
    const converted = Number(value.valueOf());
    return Number.isFinite(converted) ? converted : null;
  }
  return null;
}

/** What a change would do, read only; and what the run keeps. */
export async function previewIndexChange(options: {
  client: MongoClient;
  database: string;
  collection: string;
  change: IndexChange;
  maxTimeMS: number;
}): Promise<IndexPreview> {
  const { client, database, collection, change, maxTimeMS } = options;
  const existing = await indexesOf(client, database, collection, maxTimeMS);
  const documents = await client
    .db(database)
    .collection(collection)
    .estimatedDocumentCount({ maxTimeMS })
    .catch(() => null);
  const target = scriptCollectionText(collection);
  const base = { database, collection, change };
  const click = { by: 'click' } as const;

  switch (change.kind) {
    case 'create': {
      const index = indexDocument(change.spec);
      const name = String(index['name']);
      const notes: IndexNote[] = ['indexBuild'];
      const key: unknown = index['key'];
      const keyDocument = Object.fromEntries(key as Map<string, unknown>);
      if (existing.some((other) => other['name'] === name || sameKeys(other['key'], keyDocument))) {
        notes.push('indexExists');
      }
      if (change.spec.unique) notes.push('uniqueMayFail');
      if (change.spec.hidden) notes.push('hiddenKept');
      return {
        plan: { ...base, name, index, confirm: click },
        response: {
          kind: 'create',
          name,
          statement: indexScriptText(collection, change.spec),
          documents,
          notes,
          confirm: click,
        },
      };
    }
    case 'drop': {
      if (change.name === '_id_') {
        throw new UserFacingError('INVALID_QUERY', 'The _id index cannot be dropped.');
      }
      const index = named(existing, change.name, collection);
      const confirm = { by: 'name', name: change.name } as const;
      return {
        plan: { ...base, name: change.name, confirm },
        response: {
          kind: 'drop',
          name: change.name,
          statement: `${target}.dropIndex(${JSON.stringify(change.name)})`,
          documents,
          notes: index['unique'] === true ? ['noUndo', 'dropsUnique'] : ['noUndo'],
          confirm,
        },
      };
    }
    case 'hide':
    case 'unhide': {
      if (change.name === '_id_') {
        throw new UserFacingError('INVALID_QUERY', 'The _id index cannot be hidden.');
      }
      named(existing, change.name, collection);
      const method = change.kind === 'hide' ? 'hideIndex' : 'unhideIndex';
      return {
        plan: { ...base, name: change.name, confirm: click },
        response: {
          kind: change.kind,
          name: change.name,
          statement: `${target}.${method}(${JSON.stringify(change.name)})`,
          documents,
          notes: change.kind === 'hide' ? ['hiddenKept'] : [],
          confirm: click,
        },
      };
    }
    case 'ttl': {
      const index = named(existing, change.name, collection);
      const key = (index['key'] ?? {}) as Document;
      if (Object.keys(key).length !== 1 || change.name === '_id_') {
        throw new UserFacingError(
          'INVALID_QUERY',
          'Only an index on one field, other than _id, can expire documents.',
        );
      }
      const from = seconds(index['expireAfterSeconds']);
      const notes: IndexNote[] = [];
      if (from === null) notes.push('ttlAdded');
      else if (change.seconds < from) notes.push('ttlShorter');
      const collMod = `{ collMod: ${JSON.stringify(collection)}, index: { name: ${JSON.stringify(change.name)}, expireAfterSeconds: ${change.seconds} } }`;
      return {
        plan: { ...base, name: change.name, confirm: click },
        response: {
          kind: 'ttl',
          name: change.name,
          statement: `db.runCommand(${collMod})`,
          documents,
          ttl: { from, to: change.seconds },
          notes,
          confirm: click,
        },
      };
    }
  }
}

/** Runs a previewed change: exactly the index the preview named or built. */
export async function runIndexChange(
  plan: IndexPlan,
  client: MongoClient,
  comment: string,
  limits: { build: number; single: number },
): Promise<IndexRunResponse> {
  const db = client.db(plan.database);
  const { change, name } = plan;
  switch (change.kind) {
    case 'create':
      // Written out as a command: the driver's helper would not send the comment Stop finds it by.
      await db.command({
        createIndexes: plan.collection,
        indexes: [plan.index],
        maxTimeMS: limits.build,
        comment,
      });
      return { name, change: 'created' };
    case 'drop':
      await db.command({
        dropIndexes: plan.collection,
        index: name,
        maxTimeMS: limits.single,
        comment,
      });
      return { name, change: 'dropped' };
    case 'hide':
    case 'unhide': {
      const hidden = change.kind === 'hide';
      await db.command({ collMod: plan.collection, index: { name, hidden }, comment });
      return { name, change: hidden ? 'hidden' : 'unhidden' };
    }
    case 'ttl':
      await db.command({
        collMod: plan.collection,
        index: { name, expireAfterSeconds: change.seconds },
        comment,
      });
      return { name, change: 'ttlChanged' };
  }
}
