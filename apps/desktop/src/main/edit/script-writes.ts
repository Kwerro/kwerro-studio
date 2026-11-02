// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, type Document, type MongoClient } from 'mongodb';
import type { ScriptStatement, ScriptValue, WriteOperation } from '@burrowly/core';
import {
  BULK_SAMPLE_SIZE,
  SCRIPT_WRITE_MAX_IDS,
  type ScriptWritePreviewResponse,
  type ScriptWriteRunResponse,
} from '@burrowly/shared';
import { numericCode } from '../browse/browse-errors';
import { UserFacingError } from '../ipc/user-facing-error';
import { driverValue, optionsOf } from '../script/script-values';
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
}

export interface ScriptWritePreview {
  plan: ScriptWritePlan;
  response: Omit<ScriptWritePreviewResponse, 'previewId'>;
}

/** The server's code for an operation stopped by killOp. */
const INTERRUPTED = 11601;

const canonical = (value: unknown): string => BSON.EJSON.stringify(value, { relaxed: false });

const notYet = (): never => {
  throw new UserFacingError('INVALID_QUERY', 'This method cannot be run from a script yet.');
};

/** A document argument, as the driver takes it. */
function documentArg(statement: ScriptStatement, name: 'document'): Document {
  const value = statement.args[name];
  if (!value) throw new UserFacingError('INVALID_QUERY', `The ${name} is missing.`);
  return driverValue(name, value) as Document;
}

/** A list-of-documents argument, as the driver takes it. */
function documentsArg(statement: ScriptStatement, name: 'documents'): Document[] {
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
    case 'updateMany':
    case 'replaceOne':
    case 'deleteOne':
    case 'deleteMany':
    case 'findOneAndUpdate':
    case 'findOneAndReplace':
    case 'findOneAndDelete':
    case 'bulkWrite':
    case 'createIndex':
    case 'createIndexes':
    case 'dropIndex':
    case 'dropIndexes':
    case 'hideIndex':
    case 'unhideIndex':
    case 'createSearchIndex':
    case 'updateSearchIndex':
    case 'dropSearchIndex':
    case 'renameCollection':
    case 'validate':
    case 'drop':
    case 'db.createCollection':
    case 'db.createView':
    case 'db.setProfilingLevel':
    case 'db.killOp':
    case 'db.dropDatabase':
      return notYet();
  }
}

/** Runs a previewed write, tagged with `comment` so that Stop can find it. */
export async function runScriptWrite(
  plan: ScriptWritePlan,
  client: MongoClient,
  comment: string,
): Promise<ScriptWriteRunResponse> {
  const { statement, operation, database, maxTimeMS } = plan;
  const target = {
    database,
    ...(plan.collection !== undefined && { collection: plan.collection }),
  };
  const collection = () => client.db(database).collection(plan.collection ?? '');
  const options = (names: readonly string[]) => ({
    ...writeOptions(statement, names),
    maxTimeMS,
    comment,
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
    case 'updateOne':
    case 'updateMany':
    case 'replaceOne':
    case 'deleteOne':
    case 'deleteMany':
    case 'findOneAndUpdate':
    case 'findOneAndReplace':
    case 'findOneAndDelete':
    case 'bulkWrite':
    case 'createIndex':
    case 'createIndexes':
    case 'dropIndex':
    case 'dropIndexes':
    case 'hideIndex':
    case 'unhideIndex':
    case 'createSearchIndex':
    case 'updateSearchIndex':
    case 'dropSearchIndex':
    case 'renameCollection':
    case 'validate':
    case 'drop':
    case 'db.createCollection':
    case 'db.createView':
    case 'db.setProfilingLevel':
    case 'db.killOp':
    case 'db.dropDatabase':
      return notYet();
  }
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
