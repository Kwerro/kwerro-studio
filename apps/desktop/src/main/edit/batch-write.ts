// SPDX-License-Identifier: GPL-3.0-or-later

import {
  MongoBulkWriteError,
  type AnyBulkWriteOperation,
  type BulkWriteResult,
  type Collection,
  type Document,
} from 'mongodb';
import {
  BsonDecodeError,
  BsonDocumentSplitter,
  decodeBsonDocument,
  fieldOf,
  type BsonDocument,
} from '@burrowly/core';
import type { ConflictMode, DataBatch } from '@burrowly/shared';
import { numericCode } from '../browse/browse-errors';
import { QueryValueError, toDriverValue } from '../query/to-driver';
import { toWriteError } from './write-errors';

/*
 * One batch of an import or a restore, from a file nobody here wrote. A
 * document's `_id` becomes `$eq` in every filter, so that an `_id` of
 * `{"$gt": 0}` is a value and never an operator. Today the server would
 * refuse the write anyway, as it cannot change an `_id`; this does not lean
 * on that. Merge uses `$literal` for the same reason: names with a dot or a
 * `$` stay names.
 */

const DUPLICATE_KEY = 11000;
const VALIDATION = 121;
/** The server's code for an operation stopped by killOp. */
const INTERRUPTED = 11601;
/**
 * Refusals that say nothing about the document: no user, a view, the time
 * limit. The next document would meet the same, so the run ends here.
 */
const ENDS_THE_RUN = new Set([13, 50, 166]);

export interface BatchTarget {
  /** Ties the batch to its job, for the comment that finds it on the server. */
  jobId: string;
  connectionId: string;
  database: string;
  collection: string;
  mode: ConflictMode;
  /** Needs the `bypassDocumentValidation` privilege on the server. */
  bypassValidation: boolean;
  /** A restore writes a time-series collection's buckets, the one system collection it may. */
  buckets?: boolean;
}

/** One document that was not written: by its place in the batch, from 0, and a code. */
export interface BatchFailure {
  index: number;
  code: string;
}

export interface BatchOutcome {
  inserted: number;
  updated: number;
  skipped: number;
  failed: number;
  failures: BatchFailure[];
  /** The run must end here: stop mode met a conflict, or the batch was killed. */
  stopped: boolean;
  /** The first refusal, for the user. It may quote the server, so it is never logged. */
  message: string | null;
}

interface PlannedWrite {
  /** The document's place in the batch. */
  index: number;
  operation: AnyBulkWriteOperation;
}

function operationFor(document: BsonDocument, mode: ConflictMode): AnyBulkWriteOperation {
  const driver = toDriverValue(document) as Document;
  const id = fieldOf(document, '_id');
  // With no `_id` there is nothing to clash with, whatever the mode.
  if (id === undefined || mode === 'stop' || mode === 'skip') {
    return { insertOne: { document: driver } };
  }
  const filter: Document = { _id: { $eq: toDriverValue(id) } };
  return mode === 'replace'
    ? { replaceOne: { filter, replacement: driver, upsert: true } }
    : {
        updateOne: {
          filter,
          update: [{ $replaceWith: { $mergeObjects: ['$$ROOT', { $literal: driver }] } }],
          upsert: true,
        },
      };
}

/** Plans each document, and notes those that cannot be sent. */
function plan(
  batch: DataBatch,
  mode: ConflictMode,
): { writes: PlannedWrite[]; failures: BatchFailure[] } {
  const splitter = new BsonDocumentSplitter();
  const pieces = splitter.push(batch.bytes);
  splitter.finish();

  const writes: PlannedWrite[] = [];
  const failures: BatchFailure[] = [];
  for (const [index, { bytes }] of pieces.entries()) {
    try {
      writes.push({ index, operation: operationFor(decodeBsonDocument(bytes), mode) });
    } catch (error: unknown) {
      if (error instanceof BsonDecodeError) {
        failures.push({ index, code: `document-${error.code}` });
      } else if (error instanceof QueryValueError) {
        failures.push({ index, code: 'unsupportedType' });
      } else {
        throw error;
      }
      // What follows a bad document is not written when the run must stop at it.
      if (mode === 'stop') break;
    }
  }
  return { writes, failures };
}

/** What of a batch could not be sent, as a run would find it. Nothing is written. */
export const checkBatch = (batch: DataBatch): BatchFailure[] => plan(batch, 'skip').failures;

/**
 * Whether a duplicate key is on `_id` and no other unique index. The driver
 * gives only the message, and the value it quotes comes from the file, so
 * the start is compared whole. Anything else counts as a failure, never as
 * skipped: a skip says the document was already there.
 */
const isIdClash = (message: string, { dbName, collectionName }: Collection) =>
  message.startsWith(
    `E11000 duplicate key error collection: ${dbName}.${collectionName} index: _id_ dup key:`,
  );

const failureCode = (code: number | undefined) => {
  if (code === DUPLICATE_KEY) return 'duplicateKey';
  return code === VALIDATION ? 'validation' : `server-${code ?? 'unknown'}`;
};

const counts = (result: BulkWriteResult) => ({
  inserted: result.insertedCount + result.upsertedCount,
  updated: result.matchedCount,
});

/** Sends one batch. Refusals of single documents are counted; others throw. */
export async function writeBatch(
  target: Collection,
  { mode, bypassValidation }: Pick<BatchTarget, 'mode' | 'bypassValidation'>,
  batch: DataBatch,
  options: { comment: string; maxTimeMS: number },
): Promise<BatchOutcome> {
  const { writes, failures } = plan(batch, mode);
  const outcome: BatchOutcome = {
    inserted: 0,
    updated: 0,
    skipped: 0,
    failed: 0,
    failures,
    stopped: mode === 'stop' && failures.length > 0,
    message: null,
  };
  outcome.failed = failures.length;
  if (writes.length === 0) return outcome;

  try {
    const result = await target.bulkWrite(
      writes.map(({ operation }) => operation),
      {
        ...options,
        ordered: mode === 'stop',
        // The driver would replace an `_id` of null with a new one, changing the file's value.
        forceServerObjectId: true,
        ...(bypassValidation && { bypassDocumentValidation: true }),
      },
    );
    return { ...outcome, ...counts(result) };
  } catch (error: unknown) {
    if (!(error instanceof MongoBulkWriteError)) throw error;
    const refused = [error.writeErrors].flat();
    if (numericCode(error) === INTERRUPTED) {
      return { ...outcome, ...counts(error.result), stopped: true };
    }
    // Refused as a whole: a view, a lost connection, a time limit.
    if (refused.length === 0) throw error;

    const done = { ...outcome, ...counts(error.result) };
    for (const { index, code, errmsg } of refused) {
      if (mode === 'skip' && code === DUPLICATE_KEY && isIdClash(errmsg ?? '', target)) {
        done.skipped += 1;
        continue;
      }
      done.failed += 1;
      done.failures.push({ index: writes[index]?.index ?? index, code: failureCode(code) });
      done.message ??= toWriteError(refusalOf(code, errmsg)).message;
      done.stopped ||= ENDS_THE_RUN.has(code ?? 0);
    }
    done.stopped ||= mode === 'stop';
    return done;
  }
}

/** One document's refusal, in the shape the write errors read. */
const refusalOf = (code: number | undefined, errmsg: string | undefined) => ({
  code,
  errmsg,
  message: errmsg,
});
