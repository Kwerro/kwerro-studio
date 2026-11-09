// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import {
  BSON,
  ObjectId,
  type ClientSession,
  type Collection,
  type Db,
  type Document,
  type MongoClient,
} from 'mongodb';
import {
  diffDocuments,
  documentId,
  inlineLiteralText,
  parseDocumentText,
  isWriteOperation,
  sameValue,
  type BsonDocument,
  type BsonValue,
} from '@burrowly/core';
import {
  BULK_SAMPLE_SIZE,
  SYSTEM_COLLECTION_PREFIX,
  type BulkKind,
  type BulkPreviewResponse,
  type BulkRunResponse,
  type CancelResponse,
  type CollectionRef,
  type CollectionType,
  type DataBatch,
  type DeleteDocumentResponse,
  type InsertDocumentResponse,
  type EditTargetRequest,
  type EditTargetResponse,
  type IpcParsedRequest,
  type PipelineWritePreviewResponse,
  type PipelineWriteRunResponse,
  type ScriptWritePreviewResponse,
  type ScriptWriteRunResponse,
  type UndoListResponse,
  type UndoOutcome,
  type UpdateDocumentResponse,
  type UpdateOutcome,
  type GridfsDeleteRequest,
  type GridfsDeleteResponse,
  type IndexPreviewRequest,
  type KillOpRequest,
  type KillOpResponse,
  type IndexPreviewResponse,
  type IndexRunRequest,
  type IndexRunResponse,
} from '@burrowly/shared';
import { numericCode, queryRejection, toBrowseError } from '../browse/browse-errors';
import { mentionsWhere, PRESERVE_TYPES } from '../browse/browse-service';
import type { OperationErrors, ReadOperations } from '../browse/read-operations';
import type { ConnectionStore } from '../connections/connection-store';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import { namesCurrentOps } from '../shell/password-gate';
import { aggregateRead } from '../aggregate/read-pipeline';
import {
  aggregateStatement,
  databaseNameFor,
  pipelineMaxTime,
  pipelineText,
  pipelineWriteOptions,
} from '../script/aggregate-statement';
import { position, queryDocument } from '../query/query-documents';
import { parsedStatement } from '../script/script-values';
import { writeBatch, type BatchOutcome, type BatchTarget } from './batch-write';
import {
  assertRestoreStep,
  runRestoreStep,
  type RestoreStep,
  type RestoreTargetListing,
} from './restore-writes';
import { bulkUpdate } from './bulk-plan';
import { driverValue, holdsIntegerLikeNames, planUpdate, unverifiable } from './update-plan';
import { UndoJournal, type ChangePlace, type UndoEntry } from './undo-journal';
import {
  previewScriptWrite,
  runScriptWrite,
  scriptWritePartial,
  type ScriptWritePlan,
} from './script-writes';
import { previewIndexChange, runIndexChange, toIndexError, type IndexPlan } from './index-writes';
import { toUserCommandError, toWriteError } from './write-errors';
import { writePipeline, type WritePipeline } from './write-pipeline';

const DEFAULT_MAX_TIME_MS = 30_000;

/** MongoDB 5.0, the first with `$getField`, which compare-and-set saves need. */
const DOCUMENT_EDITS_MIN_WIRE_VERSION = 13;

/** Time-series collections keep their documents (and their shard key) here. */
const BUCKETS_PREFIX = 'system.buckets.';

const WRITE_ERRORS: OperationErrors = { toError: toWriteError, logPrefix: 'edit' };
/** Where a GridFS write goes. */
export interface GridfsTarget {
  connectionId: string;
  database: string;
  bucket: string;
}

/** Index changes: the server's reason for refusing one is shown, as it is about the index. */
const INDEX_ERRORS: OperationErrors = { toError: toIndexError, logPrefix: 'edit' };
/** Previews read with the user's filter: the server's refusal of the filter is shown. */
const PREVIEW_ERRORS: OperationErrors = {
  toError: (error) => queryRejection(error) ?? toBrowseError(error),
  logPrefix: 'edit',
};

/**
 * A pipeline that writes: refusals the server gives writes read as such;
 * its refusal of a stage is shown as for any pipeline.
 */
const PIPELINE_WRITE_ERRORS: OperationErrors = {
  toError: (error) => {
    const mapped = toWriteError(error);
    return mapped.code === 'WRITE_REFUSED' ? mapped : (queryRejection(error) ?? mapped);
  },
  logPrefix: 'edit',
};

/** Server-side limit of a bulk change. */
const BULK_MAX_TIME_MS = 5 * 60_000;
/** An index build from a script reads every document: it may take this long. */
const INDEX_MAX_TIME_MS = 60 * 60_000;
/** Counting what a bulk change matches; after this the count is unknown. */
const PREVIEW_COUNT_MAX_TIME_MS = 5_000;
/** How long a preview may be run after it was shown. */
const PREVIEW_LIFETIME_MS = 5 * 60_000;
/** The server's code for an operation stopped by killOp. */
const INTERRUPTED = 11601;

/** A bulk change as previewed: exactly what runs when the user confirms it. */
interface BulkPreview {
  connectionId: string;
  database: string;
  collection: string;
  kind: BulkKind;
  filter: Document;
  update: Document | Document[] | undefined;
  wholeCollection: boolean;
  expiresAt: number;
}

/** A pipeline that writes, as previewed: exactly what runs when the user confirms it. */
interface PipelinePreview {
  connectionId: string;
  database: string;
  collection: string;
  pipeline: WritePipeline;
  /** A `db.aggregate`, which runs on the database (`database`), not a collection. */
  onDatabase: boolean;
  /** A Script statement's options (collation, let, …); empty for the builder's pipelines. */
  options: Document;
  /** The run's server-side limit. */
  maxTimeMS: number;
  replaces: boolean;
  expiresAt: number;
}

/** A Script-mode write as previewed, with where it came from for history. */
interface ScriptPreview extends ScriptWritePlan {
  connectionId: string;
  /** The tab's collection, where a statement on the database is kept in history. */
  tabCollection: string;
  /** The statement as written, recorded once it has run. */
  text: string;
  expiresAt: number;
}

/** A Script-mode write that ran, with what history keeps of it. */
export interface ScriptWriteDone {
  response: ScriptWriteRunResponse;
  history: { ref: CollectionRef; statement: string };
}

export interface WriteServiceOptions {
  /** The current time in ms, for preview expiry. */
  now?: () => number;
  /** The saved profile is read again before every write, so read-only applies at once. */
  profiles: Pick<ConnectionStore, 'profile'>;
  /** Shared with the readers: one registry of running operations, one cancel path. */
  operations: ReadOperations;
  logger: Logger;
  /** Server-side time limit for a single-document write. */
  maxTimeMs?: number;
  /** Server-side time limit for a bulk change (5 minutes). */
  bulkMaxTimeMs?: number;
  /** Server-side time limit for an index build from a script (an hour). */
  indexMaxTimeMs?: number;
  /** The session's undoable changes; one is made when not given. */
  journal?: UndoJournal;
}

/** Aborts an `_id` change whose old document no longer matches. */
class NotReplaced extends Error {}

/**
 * Reads document text from the renderer. Messages give a position, never
 * the text, which holds the user's data.
 */
function readDocument(text: string, which: 'original' | 'edited'): BsonDocument {
  const parsed = parseDocumentText(text);
  if (!parsed.ok) {
    const { line, column } = position(text, parsed.error.offset);
    throw new UserFacingError(
      'INVALID_REQUEST',
      which === 'edited'
        ? `The document is not valid (line ${line}, column ${column}).`
        : 'The document as it was read could not be understood. Reload it and try again.',
    );
  }
  return parsed.value;
}

/**
 * A bulk change that stopped part way is not undone: say so. A server
 * interruption is how a killed operation ends.
 */
function partial(error: unknown): unknown {
  const code = error instanceof UserFacingError ? error.code : undefined;
  if (code === 'CANCELLED' || numericCode(error) === INTERRUPTED) {
    return new UserFacingError(
      'CANCELLED',
      'Stopped. Documents changed before the stop stay changed; refresh to see them.',
    );
  }
  if (code === 'TIMEOUT') {
    return new UserFacingError(
      'TIMEOUT',
      'The change took longer than 5 minutes and was stopped. Documents changed before then stay changed.',
    );
  }
  return error;
}

/**
 * A pipeline that writes and stopped part way. `$out` replaces its target
 * only once it finishes, so the target is as it was; what `$merge` wrote
 * before the stop stays.
 */
function pipelinePartial(error: unknown, { operator, target }: WritePipeline): unknown {
  const code = error instanceof UserFacingError ? error.code : undefined;
  const stopped = code === 'CANCELLED' || numericCode(error) === INTERRUPTED;
  if (!stopped && code !== 'TIMEOUT') {
    if (operator === '$merge' && error instanceof UserFacingError) {
      return new UserFacingError(
        error.code,
        `${error.message} Documents written to ${target.collection} before the error stay there.`,
      );
    }
    return error;
  }
  const why = stopped ? 'Stopped.' : 'The pipeline took longer than 5 minutes and was stopped.';
  const after =
    operator === '$out'
      ? `$out replaces ${target.collection} only when the pipeline finishes, so it was not changed.`
      : `Documents written to ${target.collection} before then stay there; refresh to see them.`;
  return new UserFacingError(stopped ? 'CANCELLED' : 'TIMEOUT', `${why} ${after}`);
}

const DUPLICATE_KEY = 11000;

function placeOf({ connectionId, database, collection }: ChangePlace): ChangePlace {
  return { connectionId, database, collection };
}

/** How an edit's outcome reads when it was an undo. */
function undoOutcome(outcome: UpdateOutcome): UndoOutcome {
  switch (outcome) {
    case 'saved':
    case 'unchanged':
      return 'undone';
    case 'conflict':
      return 'changed';
    case 'gone':
      return 'gone';
  }
}

/** Reads the `_id` of one document, as the renderer wrote it. */
function readId(text: string): BsonValue {
  const parsed = parseDocumentText(`{ _id: ${text} }`);
  const [field, extra] = parsed.ok ? parsed.value.fields : [];
  if (!field || extra || field[0] !== '_id') {
    throw new UserFacingError('INVALID_REQUEST', 'The _id of the document is not valid.');
  }
  return field[1];
}

function collectionType(type: unknown): CollectionType {
  return type === 'view' || type === 'timeseries' ? type : 'collection';
}

/**
 * The one way Burrowly changes data. Every write goes through `write`, which
 * refuses read-only connections before anything reaches the server. Code
 * elsewhere in main may not call the driver's write methods (an ESLint rule
 * enforces it), so this check cannot be skipped.
 */
export class WriteService {
  private readonly previews = new Map<string, BulkPreview>();
  private readonly pipelinePreviews = new Map<string, PipelinePreview>();
  private readonly scriptPreviews = new Map<string, ScriptPreview>();
  /** Index changes previewed and not yet run, by preview id. */
  private readonly indexPreviews = new Map<
    string,
    IndexPlan & { connectionId: string; expiresAt: number }
  >();
  /** Running bulk changes and pipelines by request id: where they run and the comment that finds them. */
  private readonly runs = new Map<string, { connectionId: string; comment: string }>();

  private readonly journal: UndoJournal;

  constructor(private readonly options: WriteServiceOptions) {
    this.journal = options.journal ?? new UndoJournal();
  }

  /** What the server allows on a collection, for turning off edit actions it would refuse. */
  targetInfo({
    connectionId,
    database,
    collection,
  }: EditTargetRequest): Promise<EditTargetResponse> {
    return this.options.operations.run('edit_target_info', connectionId, async (client) => {
      const hello = await client.db('admin').command({ hello: 1 }, { timeoutMS: this.maxTimeMs });
      const entry = await this.collectionEntry(client, database, collection);
      const type = collectionType(entry['type']);
      const options = (entry['options'] ?? {}) as Document;
      const sharded = hello['msg'] === 'isdbgrid';
      const keyCollection = type === 'timeseries' ? `${BUCKETS_PREFIX}${collection}` : collection;
      return {
        type,
        capped: options['capped'] === true,
        shardKey: sharded ? await this.shardKey(client, `${database}.${keyCollection}`) : [],
        documentEdits:
          typeof hello['maxWireVersion'] === 'number' &&
          hello['maxWireVersion'] >= DOCUMENT_EDITS_MIN_WIRE_VERSION,
      };
    });
  }

  /**
   * Saves the difference between the document as the user read it and as
   * they edited it. Only the changed paths are written, and only while they
   * still hold what the user saw: if anyone changed them meanwhile, nothing
   * is written and the outcome says so. A new `_id` copies the document
   * under it and deletes the old one, once the user confirmed it.
   */
  async updateDocument(
    request: IpcParsedRequest<'edit:update-document'>,
  ): Promise<UpdateDocumentResponse> {
    const original = readDocument(request.original, 'original');
    const edited = readDocument(request.edited, 'edited');
    const id = documentId(original);
    if (!id) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        'This document has no _id, so it cannot be saved.',
      );
    }
    const newId = documentId(edited);
    if (!newId) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        'A document needs an _id. Put the _id field back.',
      );
    }
    const place = placeOf(request);
    // Text lengths stand in for the memory the versions hold.
    const size = (request.original.length + request.edited.length) * 2;
    if (!sameValue(id, newId)) {
      if (!request.confirmIdChange) {
        throw new UserFacingError('INVALID_REQUEST', 'Changing the _id must be confirmed first.');
      }
      const outcome = await this.replaceId(place, original, edited, id);
      if (outcome !== 'saved') return { outcome };
      const action = { kind: 'idChange', id, newId, before: original, after: edited } as const;
      return { outcome, undoId: this.journal.add(place, action, size) };
    }
    const outcome = await this.applyUpdate(place, id, original, edited);
    if (outcome !== 'saved') return { outcome };
    const action = { kind: 'update', id, before: original, after: edited } as const;
    return { outcome, undoId: this.journal.add(place, action, size) };
  }

  /** Writes what changed from `original` to `edited`, while those paths still hold `original`. */
  private async applyUpdate(
    place: ChangePlace,
    id: BsonValue,
    original: BsonDocument,
    edited: BsonDocument,
  ): Promise<UpdateOutcome> {
    const changes = diffDocuments(original, edited);
    if (changes.length === 0) return 'unchanged';
    const plan = planUpdate(id, original, edited, changes);
    return this.write('update_document', place.connectionId, async (client) => {
      const target = client.db(place.database).collection(place.collection);
      const result = await target.updateOne(plan.filter, plan.update, {
        maxTimeMS: this.maxTimeMs,
      });
      return result.matchedCount > 0 ? 'saved' : await this.missedBecause(target, id);
    });
  }

  /**
   * Gives a document a new `_id`: inserts the edited document and deletes
   * the old one, only while the old one is exactly as the user read it.
   * On a replica set or sharded cluster both happen in one transaction; on
   * a standalone server the copy is removed again if the old one changed.
   */
  private async replaceId(
    place: ChangePlace,
    original: BsonDocument,
    edited: BsonDocument,
    id: BsonValue,
  ): Promise<UpdateOutcome> {
    // The whole document is compared, so all of it must be comparable.
    if (holdsIntegerLikeNames(original)) throw unverifiable();
    const unchanged: Document = {
      _id: driverValue(id),
      $expr: { $eq: ['$$ROOT', { $literal: driverValue(original) }] },
    };
    const replacement = driverValue(edited) as Document;
    return this.write('change_document_id', place.connectionId, async (client) => {
      const target = client.db(place.database).collection(place.collection);
      const hello = await client.db('admin').command({ hello: 1 }, { timeoutMS: this.maxTimeMs });
      let replaced = false;
      if (typeof hello['setName'] === 'string' || hello['msg'] === 'isdbgrid') {
        const session = client.startSession();
        try {
          await session.withTransaction(
            async () => {
              await target.insertOne(replacement, { session });
              const { deletedCount } = await target.deleteOne(unchanged, { session });
              if (deletedCount === 0) throw new NotReplaced();
            },
            { maxCommitTimeMS: this.maxTimeMs },
          );
          replaced = true;
        } catch (error: unknown) {
          if (!(error instanceof NotReplaced)) throw error;
        } finally {
          await session.endSession();
        }
      } else {
        await target.insertOne(replacement, { maxTimeMS: this.maxTimeMs });
        const { deletedCount } = await target.deleteOne(unchanged, { maxTimeMS: this.maxTimeMs });
        replaced = deletedCount > 0;
        if (!replaced) {
          const copy: unknown = replacement['_id'];
          await target.deleteOne({ _id: copy } as Document, {
            maxTimeMS: this.maxTimeMs,
          });
        }
      }
      return replaced ? 'saved' : await this.missedBecause(target, id);
    });
  }

  /**
   * Inserts one document, as written: every type and the field order are
   * kept. A document without an `_id` gets a new ObjectId, as its first field.
   */
  async insertDocument(
    request: IpcParsedRequest<'edit:insert-document'>,
  ): Promise<InsertDocumentResponse> {
    const written = readDocument(request.document, 'edited');
    const given = documentId(written);
    const id: BsonValue = given ?? { type: 'objectId', hex: new ObjectId().toHexString() };
    const complete: BsonDocument = given
      ? written
      : { type: 'document', fields: [['_id', id], ...written.fields] };
    const stored = driverValue(complete) as Document;
    await this.write('insert_document', request.connectionId, (client) =>
      // The _id is always there; the driver must not add one of its own.
      client
        .db(request.database)
        .collection(request.collection)
        .insertOne(stored, { maxTimeMS: this.maxTimeMs, forceServerObjectId: true }),
    );
    const action = { kind: 'insert', id, document: complete } as const;
    return {
      id: BSON.EJSON.stringify({ _id: driverValue(id) }, { relaxed: false }),
      undoId: this.journal.add(placeOf(request), action, request.document.length * 2),
    };
  }

  /** Deletes one document by `_id`; `gone` when it was not there any more. */
  async deleteDocument(
    request: IpcParsedRequest<'edit:delete-document'>,
  ): Promise<DeleteDocumentResponse> {
    const id = readId(request.id);
    // An _id document whose field order is unknown would not match the stored one.
    if (holdsIntegerLikeNames(id)) throw unverifiable();
    const deleted = await this.write('delete_document', request.connectionId, (client) =>
      client
        .db(request.database)
        .collection(request.collection)
        .findOneAndDelete({ _id: driverValue(id) } as Document, {
          ...PRESERVE_TYPES,
          maxTimeMS: this.maxTimeMs,
        }),
    );
    if (!deleted) return { outcome: 'gone' };
    // The deleted version, as the server returned it, is what undo inserts again.
    const action = { kind: 'delete', id, document: deleted } as const;
    const size = BSON.calculateObjectSize(deleted);
    return { outcome: 'deleted', undoId: this.journal.add(placeOf(request), action, size) };
  }

  /** The connection's single-document changes this session that can still be undone. */
  undoList(connectionId: string): UndoListResponse {
    return {
      entries: this.journal.list(connectionId).map((entry) => ({
        undoId: entry.undoId,
        kind: entry.kind,
        database: entry.database,
        collection: entry.collection,
        id: inlineLiteralText(entry.id),
        at: new Date(entry.at).toISOString(),
      })),
    };
  }

  /**
   * Takes back one single-document change, through the same checks as any
   * edit: only if the document is still as the change left it. Undoing is a
   * write, so it is refused on a read-only connection.
   */
  async undo(undoId: string): Promise<{ outcome: UndoOutcome }> {
    const entry = this.journal.get(undoId);
    if (!entry) return { outcome: 'expired' };
    const outcome = await this.reverse(entry);
    // A document that is gone, or a change already undone, has nothing left to undo.
    if (outcome === 'undone' || outcome === 'gone') this.journal.remove(undoId);
    this.options.logger.info('edit.undo', { kind: entry.kind, outcome });
    return { outcome };
  }

  /** Forgets a connection's undoable changes, when it disconnects or is deleted. */
  forgetConnection(connectionId: string): void {
    this.journal.forget(connectionId);
  }

  private async reverse(entry: UndoEntry): Promise<UndoOutcome> {
    switch (entry.kind) {
      case 'update':
        return undoOutcome(await this.applyUpdate(entry, entry.id, entry.after, entry.before));
      case 'idChange':
        return undoOutcome(await this.replaceId(entry, entry.after, entry.before, entry.newId));
      case 'insert': {
        // Inserted exactly as recorded, so the whole document can be compared.
        const unchanged: Document = {
          _id: driverValue(entry.id),
          $expr: { $eq: ['$$ROOT', { $literal: driverValue(entry.document) }] },
        };
        return this.write('undo_insert', entry.connectionId, async (client) => {
          const target = client.db(entry.database).collection(entry.collection);
          const { deletedCount } = await target.deleteOne(unchanged, { maxTimeMS: this.maxTimeMs });
          return deletedCount > 0
            ? 'undone'
            : undoOutcome(await this.missedBecause(target, entry.id));
        });
      }
      case 'delete':
        return this.write('undo_delete', entry.connectionId, async (client) => {
          try {
            await client
              .db(entry.database)
              .collection(entry.collection)
              .insertOne(entry.document, { maxTimeMS: this.maxTimeMs, forceServerObjectId: true });
            return 'undone';
          } catch (error: unknown) {
            if (numericCode(error) === DUPLICATE_KEY) return 'exists';
            throw error;
          }
        });
    }
  }

  /**
   * What a bulk update or delete would touch: how many documents the filter
   * matches, how many the collection holds, and a few of the matches. Changes
   * nothing. The parsed filter and update are kept under the returned id, so
   * that exactly this change runs once confirmed.
   */
  async bulkPreview(request: IpcParsedRequest<'edit:bulk-preview'>): Promise<BulkPreviewResponse> {
    await this.assertWritable(request.connectionId);
    const filter = queryDocument(request.filter, 'filter') ?? {};
    const update = request.kind === 'update' ? bulkUpdate(request.update ?? '') : undefined;
    const counted = await this.options.operations.run(
      'bulk_preview',
      request.connectionId,
      async (client) => {
        const target = client.db(request.database).collection(request.collection);
        const [matched, total, samples] = await Promise.all([
          target
            .countDocuments(filter, { maxTimeMS: PREVIEW_COUNT_MAX_TIME_MS })
            .catch((error: unknown) => {
              // Counting is an aggregation, where the server refuses $where.
              const whereRefused = queryRejection(error) !== undefined && mentionsWhere(filter);
              if (toBrowseError(error).code === 'TIMEOUT' || whereRefused) return null;
              throw error;
            }),
          target.estimatedDocumentCount({ maxTimeMS: this.maxTimeMs }).catch(() => null),
          target
            .find(filter, { ...PRESERVE_TYPES, limit: BULK_SAMPLE_SIZE, maxTimeMS: this.maxTimeMs })
            .toArray(),
        ]);
        return {
          matched,
          total,
          samples: samples.map((document) => BSON.EJSON.stringify(document, { relaxed: false })),
        };
      },
      undefined,
      PREVIEW_ERRORS,
    );
    const { matched, total } = counted;
    // Unknown counts are treated as everything: the user confirms by name.
    const wholeCollection =
      Object.keys(filter).length === 0 || matched === null || (total !== null && matched >= total);
    const now = this.now();
    for (const [id, preview] of this.previews)
      if (preview.expiresAt <= now) this.previews.delete(id);
    const previewId = randomUUID();
    this.previews.set(previewId, {
      connectionId: request.connectionId,
      database: request.database,
      collection: request.collection,
      kind: request.kind,
      filter,
      update,
      wholeCollection,
      expiresAt: now + PREVIEW_LIFETIME_MS,
    });
    return { previewId, ...counted, wholeCollection };
  }

  /**
   * Runs a previewed bulk change, once. A change that reaches every document
   * needs the collection's name as confirmation. It can be stopped with
   * `cancel`; whatever it changed before then stays changed.
   */
  async bulkRun({
    previewId,
    requestId,
    confirmation,
  }: IpcParsedRequest<'edit:bulk-run'>): Promise<BulkRunResponse> {
    const preview = this.previews.get(previewId);
    if (!preview || preview.expiresAt <= this.now()) {
      this.previews.delete(previewId);
      throw new UserFacingError(
        'INVALID_REQUEST',
        'This preview has expired. Preview the change again.',
      );
    }
    if (preview.wholeCollection && confirmation !== preview.collection) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        `Type the collection name, ${preview.collection}, to confirm a change to every document.`,
      );
    }
    this.previews.delete(previewId);
    const { connectionId, kind, filter, update } = preview;
    const comment = `burrowly-bulk:${requestId}`;
    this.runs.set(requestId, { connectionId, comment });
    try {
      const result = await this.write(
        `bulk_${kind}`,
        connectionId,
        async (client) => {
          const target = client.db(preview.database).collection(preview.collection);
          const options = { maxTimeMS: this.options.bulkMaxTimeMs ?? BULK_MAX_TIME_MS, comment };
          if (update) {
            const { matchedCount, modifiedCount } = await target.updateMany(
              filter,
              update,
              options,
            );
            return { matched: matchedCount, changed: modifiedCount };
          }
          const { deletedCount } = await target.deleteMany(filter, options);
          return { matched: deletedCount, changed: deletedCount };
        },
        requestId,
      );
      this.options.logger.info('edit.bulk_done', { kind, ...result });
      return result;
    } catch (error: unknown) {
      throw partial(error);
    } finally {
      this.runs.delete(requestId);
    }
  }

  /**
   * Writes one batch of an import or restore. Every batch checks the saved
   * profile again, so turning on read-only stops a run at its next batch
   * with nothing sent. `cancel(jobId)` kills the batch on the server.
   */
  async writeBatch(target: BatchTarget, batch: DataBatch): Promise<BatchOutcome> {
    const { jobId, connectionId, collection } = target;
    const buckets = target.buckets === true && collection.startsWith(BUCKETS_PREFIX);
    if (collection.startsWith(SYSTEM_COLLECTION_PREFIX) && !buckets) {
      throw new UserFacingError('INVALID_REQUEST', 'System collections cannot be written to.');
    }
    const comment = `burrowly-import:${jobId}`;
    this.runs.set(jobId, { connectionId, comment });
    try {
      return await this.write(
        'write_batch',
        connectionId,
        (client) =>
          writeBatch(client.db(target.database).collection(target.collection), target, batch, {
            comment,
            maxTimeMS: this.options.bulkMaxTimeMs ?? BULK_MAX_TIME_MS,
          }),
        jobId,
      );
    } finally {
      this.runs.delete(jobId);
    }
  }

  /**
   * The collections of the database a restore writes into, by kind. Refuses
   * read-only connections before anything is read, as the writes will.
   */
  async restoreTarget({
    connectionId,
    database,
  }: {
    connectionId: string;
    database: string;
  }): Promise<RestoreTargetListing> {
    await this.assertWritable(connectionId);
    return this.options.operations.run('restore_target', connectionId, async (client) => {
      const hello = await client.db('admin').command({ hello: 1 }, { timeoutMS: this.maxTimeMs });
      const db = client.db(database);
      let entries: Document[];
      try {
        entries = await db.listCollections({}, { nameOnly: true }).toArray();
      } catch (error: unknown) {
        if (toBrowseError(error).code !== 'UNAUTHORIZED') throw error;
        entries = await db
          .listCollections({}, { nameOnly: true, authorizedCollections: true })
          .toArray();
      }
      return {
        collections: entries.map((entry) => ({
          name: String(entry['name']),
          type: collectionType(entry['type']),
        })),
        sharded: hello['msg'] === 'isdbgrid',
      };
    });
  }

  /**
   * One of a restore's changes besides its documents: a collection or view
   * created, an index built, a staged collection swapped in, a drop. Checks
   * the profile each time, as batches do, and `cancel(jobId)` kills it.
   */
  async restoreStep(
    jobId: string,
    connectionId: string,
    database: string,
    step: RestoreStep,
  ): Promise<void> {
    assertRestoreStep(database, step);
    const comment = `burrowly-import:${jobId}`;
    this.runs.set(jobId, { connectionId, comment });
    try {
      await this.write(
        `restore_${step.kind}`,
        connectionId,
        (client) => runRestoreStep(client, database, step, comment),
        jobId,
      );
    } finally {
      this.runs.delete(jobId);
    }
  }

  /**
   * What an import would write into. Refuses read-only connections before
   * anything is read from the server, as the writes themselves will.
   */
  async importTarget({ connectionId, database, collection }: CollectionRef) {
    await this.assertWritable(connectionId);
    return this.options.operations.run('import_target', connectionId, async (client) => {
      const entry = await this.collectionEntry(client, database, collection).catch(
        (error: unknown) => {
          if (error instanceof UserFacingError && error.code === 'NOT_FOUND') return undefined;
          throw error;
        },
      );
      const type = collectionType(entry?.['type']);
      if (!entry || type === 'view') {
        return { exists: entry !== undefined, type, documents: entry ? null : 0 };
      }
      const documents = await client
        .db(database)
        .collection(collection)
        .estimatedDocumentCount({ maxTimeMS: this.maxTimeMs })
        .catch(() => null);
      return { exists: true, type, documents };
    });
  }

  /**
   * What a pipeline ending in `$out` or `$merge` would do: where it writes,
   * whether that collection exists and how many documents it holds, and
   * how many documents the stages before the write output. Changes
   * nothing. The parsed pipeline is kept under the returned id, so that
   * exactly it runs once confirmed.
   */
  async pipelinePreview(
    request: IpcParsedRequest<'edit:pipeline-preview'>,
  ): Promise<PipelineWritePreviewResponse> {
    await this.assertWritable(request.connectionId);
    const runMax = this.options.bulkMaxTimeMs ?? BULK_MAX_TIME_MS;
    // A Script-mode aggregate brings its options and may name another collection.
    const statement = request.script ? aggregateStatement(request.script) : undefined;
    const text = statement ? pipelineText(statement) : request.pipeline;
    const onDatabase = statement?.operation === 'db.aggregate';
    // A db.aggregate starting with $currentOp runs on admin, where an unqualified $out writes too.
    const firstOperator = Object.keys(writePipeline(text, request.database).stages[0] ?? {})[0];
    const database = onDatabase
      ? databaseNameFor(request.database, firstOperator ?? '')
      : request.database;
    const pipeline = writePipeline(text, database);
    const collection = statement?.collection?.name ?? request.collection;
    const options = statement ? pipelineWriteOptions(statement) : {};
    const maxTimeMS = statement ? pipelineMaxTime(statement, runMax) : runMax;
    const { target } = pipeline;
    const found = await this.options.operations.run(
      'pipeline_write_preview',
      request.connectionId,
      async (client) => {
        let targetExists = true;
        try {
          const listed = await client
            .db(target.database)
            .listCollections(
              { name: target.collection },
              { nameOnly: true, maxTimeMS: this.maxTimeMs },
            )
            .toArray();
          targetExists = listed.length > 0;
        } catch (error: unknown) {
          // Not allowed to list: assume it exists, so replacing it is confirmed by name.
          if (toBrowseError(error).code !== 'UNAUTHORIZED') throw error;
        }
        const [targetCount, output] = await Promise.all([
          targetExists
            ? client
                .db(target.database)
                .collection(target.collection)
                .estimatedDocumentCount({ maxTimeMS: this.maxTimeMs })
                .catch(() => null)
            : null,
          this.options.operations.passwordGate.readingWhen(namesCurrentOps(pipeline.before), () =>
            this.countOutput(
              onDatabase ? client.db(database) : client.db(database).collection(collection),
              pipeline,
              options,
            ),
          ),
        ]);
        return { targetExists, targetCount, output };
      },
      undefined,
      PREVIEW_ERRORS,
    );
    const replaces = pipeline.operator === '$out' && found.targetExists;
    const now = this.now();
    for (const [id, preview] of this.pipelinePreviews)
      if (preview.expiresAt <= now) this.pipelinePreviews.delete(id);
    const previewId = randomUUID();
    this.pipelinePreviews.set(previewId, {
      connectionId: request.connectionId,
      database,
      collection,
      pipeline,
      onDatabase,
      options,
      maxTimeMS,
      replaces,
      expiresAt: now + PREVIEW_LIFETIME_MS,
    });
    return { previewId, operator: pipeline.operator, target, ...found, replaces };
  }

  /** How many documents the stages before the write output; null once that takes too long. */
  private async countOutput(
    source: Collection | Db,
    pipeline: WritePipeline,
    options: Document,
  ): Promise<number | null> {
    const cursor = aggregateRead(source, [...pipeline.before, { $count: 'count' }], {
      allowDiskUse: true,
      ...options,
      maxTimeMS: PREVIEW_COUNT_MAX_TIME_MS,
    });
    try {
      const [result] = (await cursor.toArray()) as { count?: unknown }[];
      return Number(result?.count ?? 0);
    } catch (error: unknown) {
      if (toBrowseError(error).code === 'TIMEOUT') return null;
      throw error;
    } finally {
      await cursor.close().catch(() => undefined);
    }
  }

  /**
   * Runs a previewed pipeline that writes, once. Replacing a collection
   * with `$out` needs its name as confirmation. It may use disk, has a
   * 5-minute limit, and can be stopped with `cancel`; the error then says
   * what was written.
   */
  async pipelineRun({
    previewId,
    requestId,
    confirmation,
  }: IpcParsedRequest<'edit:pipeline-run'>): Promise<PipelineWriteRunResponse> {
    const preview = this.pipelinePreviews.get(previewId);
    if (!preview || preview.expiresAt <= this.now()) {
      this.pipelinePreviews.delete(previewId);
      throw new UserFacingError(
        'INVALID_REQUEST',
        'This preview has expired. Run the pipeline again to see what it writes.',
      );
    }
    const { pipeline, connectionId } = preview;
    const { target, operator } = pipeline;
    if (preview.replaces && confirmation !== target.collection) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        `Type the collection name, ${target.collection}, to confirm replacing it.`,
      );
    }
    this.pipelinePreviews.delete(previewId);
    const comment = `burrowly-pipeline:${requestId}`;
    this.runs.set(requestId, { connectionId, comment });
    try {
      const targetCount = await this.write(
        operator === '$out' ? 'pipeline_out' : 'pipeline_merge',
        connectionId,
        async (client) => {
          const db = client.db(preview.database);
          // A pipeline that writes could copy current operations, and a password with them.
          const { passwordGate } = this.options.operations;
          await passwordGate.readingWhen(namesCurrentOps(pipeline.stages), () =>
            (preview.onDatabase ? db : db.collection(preview.collection))
              .aggregate([...pipeline.stages], {
                allowDiskUse: true,
                ...preview.options,
                maxTimeMS: preview.maxTimeMS,
                // Always ours: Stop finds the run by it.
                comment,
              })
              .toArray(),
          );
          return client
            .db(target.database)
            .collection(target.collection)
            .estimatedDocumentCount({ maxTimeMS: this.maxTimeMs })
            .catch(() => null);
        },
        requestId,
        PIPELINE_WRITE_ERRORS,
      );
      this.options.logger.info('edit.pipeline_done', {
        operator,
        stages: pipeline.stages.length,
      });
      return { target, targetCount };
    } catch (error: unknown) {
      throw pipelinePartial(error, pipeline);
    } finally {
      this.runs.delete(requestId);
    }
  }

  /**
   * What a Script-mode write would do, and how it must be confirmed.
   * Read-only connections are refused before anything is sent. Main
   * parses the statement again; what it read is kept under the returned
   * id, so exactly this write runs, once, when confirmed.
   */
  async scriptPreview(
    request: IpcParsedRequest<'edit:script-preview'>,
  ): Promise<ScriptWritePreviewResponse> {
    await this.assertWritable(request.connectionId);
    const statement = parsedStatement(request.statement);
    const { operation } = statement;
    if (!isWriteOperation(operation)) {
      throw new UserFacingError('INVALID_QUERY', 'This statement does not change data.');
    }
    const previewed = await this.options.operations.run(
      'script_write_preview',
      request.connectionId,
      (client) =>
        previewScriptWrite({
          client,
          statement,
          operation,
          database: request.database,
          collection: statement.collection?.name ?? request.collection,
          limits: {
            single: this.maxTimeMs,
            many: this.options.bulkMaxTimeMs ?? BULK_MAX_TIME_MS,
            index: this.options.indexMaxTimeMs ?? INDEX_MAX_TIME_MS,
          },
        }),
      undefined,
      PREVIEW_ERRORS,
    );
    const now = this.now();
    for (const [id, preview] of this.scriptPreviews)
      if (preview.expiresAt <= now) this.scriptPreviews.delete(id);
    const previewId = randomUUID();
    this.scriptPreviews.set(previewId, {
      ...previewed.plan,
      connectionId: request.connectionId,
      tabCollection: request.collection,
      text: request.statement,
      expiresAt: now + PREVIEW_LIFETIME_MS,
    });
    return { previewId, ...previewed.response };
  }

  /**
   * Runs a previewed Script-mode write, once. One that drops or reaches
   * every document needs the name the preview asked for. It can be
   * stopped with `cancel`; what it did before then stays done.
   */
  /**
   * Runs a previewed statement. The shell may pass its session, so the write
   * runs in it (and in its transaction); Script mode never does.
   */
  async scriptRun(
    { previewId, requestId, confirmation }: IpcParsedRequest<'edit:script-run'>,
    session?: ClientSession,
  ): Promise<ScriptWriteDone> {
    const preview = this.scriptPreviews.get(previewId);
    if (!preview || preview.expiresAt <= this.now()) {
      this.scriptPreviews.delete(previewId);
      throw new UserFacingError(
        'INVALID_REQUEST',
        'This preview has expired. Run the statement again to see what it does.',
      );
    }
    const { confirm } = preview;
    if (confirm.by === 'name' && confirmation !== confirm.name) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        `Type the ${confirm.of} name, ${confirm.name}, to confirm.`,
      );
    }
    this.scriptPreviews.delete(previewId);
    const { connectionId, operation } = preview;
    const comment = `burrowly-script:${requestId}`;
    this.runs.set(requestId, { connectionId, comment });
    try {
      const response = await this.write(
        `script_${operation}`,
        connectionId,
        (client) => runScriptWrite(preview, client, comment, session),
        requestId,
      );
      this.options.logger.info('edit.script_done', { operation, ...response.counts });
      return {
        response,
        history: {
          ref: {
            connectionId,
            database: preview.database,
            collection: preview.statement.collection?.name ?? preview.tabCollection,
          },
          statement: preview.text,
        },
      };
    } catch (error: unknown) {
      throw scriptWritePartial(error, preview);
    } finally {
      this.runs.delete(requestId);
    }
  }

  /**
   * What an index change from the index dialog would do, and how it must be
   * confirmed. Read-only connections are refused before anything is sent.
   */
  async indexPreview(request: IndexPreviewRequest): Promise<IndexPreviewResponse> {
    await this.assertWritable(request.connectionId);
    const previewed = await this.options.operations.run(
      `index_preview_${request.change.kind}`,
      request.connectionId,
      (client) =>
        previewIndexChange({
          client,
          database: request.database,
          collection: request.collection,
          change: request.change,
          maxTimeMS: this.maxTimeMs,
        }),
      undefined,
      INDEX_ERRORS,
    );
    const now = this.now();
    for (const [id, preview] of this.indexPreviews)
      if (preview.expiresAt <= now) this.indexPreviews.delete(id);
    const previewId = randomUUID();
    this.indexPreviews.set(previewId, {
      ...previewed.plan,
      connectionId: request.connectionId,
      expiresAt: now + PREVIEW_LIFETIME_MS,
    });
    return { previewId, ...previewed.response };
  }

  /**
   * Runs a previewed index change, once. A drop needs the index's name typed.
   * A build can be stopped with `cancel`, which kills it on the server and
   * leaves no index.
   */
  async indexRun({
    previewId,
    requestId,
    confirmation,
  }: IndexRunRequest): Promise<IndexRunResponse> {
    const preview = this.indexPreviews.get(previewId);
    if (!preview || preview.expiresAt <= this.now()) {
      this.indexPreviews.delete(previewId);
      throw new UserFacingError(
        'INVALID_REQUEST',
        'This preview has expired. Open the change again to see what it does.',
      );
    }
    if (preview.confirm.by === 'name' && confirmation !== preview.confirm.name) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        `Type the index's name, ${preview.confirm.name}, to confirm.`,
      );
    }
    this.indexPreviews.delete(previewId);
    const { connectionId, change } = preview;
    const comment = `burrowly-index:${requestId}`;
    this.runs.set(requestId, { connectionId, comment });
    try {
      const response = await this.write(
        `index_${change.kind}`,
        connectionId,
        (client) =>
          runIndexChange(preview, client, comment, {
            build: this.options.indexMaxTimeMs ?? INDEX_MAX_TIME_MS,
            single: this.maxTimeMs,
          }),
        requestId,
        INDEX_ERRORS,
      );
      this.options.logger.info('edit.index_done', { operation: change.kind });
      return response;
    } finally {
      this.runs.delete(requestId);
    }
  }

  /**
   * Makes a bucket ready for an upload: the two indexes the GridFS spec asks
   * for, which the server keeps as they are when they exist. Refused on
   * read-only connections.
   */
  async gridfsPrepare({ connectionId, database, bucket }: GridfsTarget): Promise<void> {
    await this.write('gridfs_prepare', connectionId, async (client) => {
      const db = client.db(database);
      await db.command({
        createIndexes: `${bucket}.files`,
        indexes: [{ key: { filename: 1, uploadDate: 1 }, name: 'filename_1_uploadDate_1' }],
        maxTimeMS: this.maxTimeMs,
      });
      await db.command({
        createIndexes: `${bucket}.chunks`,
        indexes: [{ key: { files_id: 1, n: 1 }, name: 'files_id_1_n_1', unique: true }],
        maxTimeMS: this.maxTimeMs,
      });
    });
  }

  /**
   * Writes a batch of an upload's chunks, in order. The saved profile is read
   * again each time, so turning on read-only stops an upload at its next batch.
   */
  async gridfsChunks(target: GridfsTarget & { jobId: string }, chunks: Document[]): Promise<void> {
    await this.write('gridfs_chunks', target.connectionId, async (client) => {
      await client
        .db(target.database)
        .collection(`${target.bucket}.chunks`)
        .insertMany(chunks, { ordered: true, comment: `burrowly-gridfs:${target.jobId}` });
    });
  }

  /** Writes an upload's file document, last, once every chunk is in. */
  async gridfsFile(target: GridfsTarget & { jobId: string }, file: Document): Promise<void> {
    await this.write('gridfs_file', target.connectionId, async (client) => {
      await client
        .db(target.database)
        .collection(`${target.bucket}.files`)
        .insertOne(file, { comment: `burrowly-gridfs:${target.jobId}` });
    });
  }

  /**
   * Removes the chunks of an upload that did not finish, so no partial file
   * is left. It is the one write not refused on read-only connections: it
   * only takes back what the upload itself wrote.
   */
  async gridfsAbandon(target: GridfsTarget, fileId: unknown): Promise<void> {
    await this.options.operations.run(
      'gridfs_abandon',
      target.connectionId,
      async (client) => {
        await client
          .db(target.database)
          .collection(`${target.bucket}.chunks`)
          .deleteMany({ files_id: { $eq: fileId } }, { maxTimeMS: this.maxTimeMs });
      },
      undefined,
      WRITE_ERRORS,
    );
  }

  /**
   * Deletes files from a bucket: each one's document first, then its chunks,
   * as the GridFS spec says, so a file is never listed without its bytes.
   * Every file must exist; several need the bucket's name typed.
   */
  async gridfsDelete(request: GridfsDeleteRequest): Promise<GridfsDeleteResponse> {
    const { connectionId, database, bucket, fileIds, confirmation } = request;
    if (fileIds.length > 1 && confirmation !== bucket) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        `Type the bucket's name, ${bucket}, to delete ${fileIds.length} files.`,
      );
    }
    const ids = fileIds.map((text) => {
      try {
        return BSON.EJSON.parse(text, { relaxed: false }) as unknown;
      } catch {
        throw new UserFacingError('INVALID_REQUEST', 'A file id is not valid.');
      }
    });
    const response = await this.write('gridfs_delete', connectionId, async (client) => {
      const db = client.db(database);
      const files = db.collection(`${bucket}.files`);
      const found = await files.countDocuments({ _id: { $in: ids } } as Document, {
        maxTimeMS: this.maxTimeMs,
      });
      if (found !== ids.length) {
        throw new UserFacingError(
          'NOT_FOUND',
          'A file to delete no longer exists. Refresh the list.',
        );
      }
      const removed = await files.deleteMany({ _id: { $in: ids } } as Document, {
        maxTimeMS: this.maxTimeMs,
      });
      const chunks = await db
        .collection(`${bucket}.chunks`)
        .deleteMany({ files_id: { $in: ids } }, { maxTimeMS: this.maxTimeMs });
      return { files: removed.deletedCount, chunks: chunks.deletedCount };
    });
    this.options.logger.info('edit.gridfs_deleted', response);
    return response;
  }

  /**
   * Ends one operation with killOp. It is read again first, through the
   * password gate: an operation that ended is refused as gone, and one that
   * is no longer what the user saw (another kind or namespace under the
   * same id) is refused rather than killed. What it was is never logged.
   */
  async killOp({ connectionId, opid, expected }: KillOpRequest): Promise<KillOpResponse> {
    const response = await this.write('kill_op', connectionId, async (client) => {
      const admin = client.db('admin');
      const find = (allUsers: boolean) =>
        this.options.operations.passwordGate.readingOperations(() =>
          admin
            .aggregate(
              [
                { $currentOp: { allUsers, idleConnections: true, idleSessions: true } },
                { $match: { opid } },
                { $project: { op: 1, ns: 1 } },
              ],
              { maxTimeMS: this.maxTimeMs },
            )
            .toArray(),
        );
      let found: Document[];
      try {
        found = await find(true);
      } catch (error: unknown) {
        // Without the right to see others' operations, a user may still end their own.
        if (toBrowseError(error).code !== 'UNAUTHORIZED') throw error;
        found = await find(false);
      }
      const [operation] = found;
      if (!operation) {
        throw new UserFacingError('NOT_FOUND', 'This operation has already ended.');
      }
      const namespace =
        typeof operation['ns'] === 'string' && operation['ns'] ? operation['ns'] : null;
      if (String(operation['op']) !== expected.kind || namespace !== expected.namespace) {
        throw new UserFacingError(
          'CONFLICT',
          'This operation is no longer the one shown. Refresh the list and try again.',
        );
      }
      await admin.command({ killOp: 1, op: opid });
      return { killed: true } as const;
    });
    this.options.logger.info('edit.kill_op_done');
    return response;
  }

  /**
   * Runs a user or role command from the shell, as its command table checked
   * it (main/shell/shell-commands.ts). A successful reply says nothing more
   * than `ok`, so nothing of it is kept. It takes no signal: Stop kills it on
   * the server, and until the server answers, the shell's password gate must
   * stay shut, as the server may still show the command.
   */
  async userCommand(
    connectionId: string,
    database: string,
    name: string,
    command: Document,
  ): Promise<void> {
    const password = typeof command['pwd'] === 'string' ? command['pwd'] : undefined;
    await this.write(
      `shell_${name}`,
      connectionId,
      (client) => client.db(database).command(command),
      undefined,
      { toError: (error) => toUserCommandError(error, password), logPrefix: 'edit' },
    );
    this.options.logger.info('edit.user_command_done', { operation: name });
  }

  /**
   * Stops a running bulk change or pipeline: the server operation is killed (users may
   * kill their own operations) and the request rejects as cancelled.
   */
  async cancel(requestId: string): Promise<CancelResponse> {
    const run = this.runs.get(requestId);
    const response = this.options.operations.cancel(requestId);
    if (run) {
      await this.killOperations(run.connectionId, run.comment).catch((error: unknown) => {
        this.options.logger.warn('edit.kill_failed', { code: numericCode(error) ?? 'unknown' });
      });
    }
    return response;
  }

  /**
   * Kills the user's own server operations that carry `comment`: commands, and the
   * getMores of cursors they opened. The shell's Stop uses it too, since killOp is a
   * write command only main/edit sends.
   */
  killOperations(connectionId: string, comment: string): Promise<void> {
    return this.options.operations.run('bulk_kill', connectionId, async (client) => {
      const admin = client.db('admin');
      const operations = await admin
        .aggregate([
          { $currentOp: { allUsers: false, idleConnections: false } },
          {
            $match: {
              $or: [
                { 'command.comment': comment },
                { 'cursor.originatingCommand.comment': comment },
              ],
            },
          },
        ])
        .toArray();
      for (const operation of operations) {
        await admin.command({ killOp: 1, op: operation['opid'] as unknown });
      }
    });
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /** Why a compare-and-set matched nothing: the document changed, or it is gone. */
  private async missedBecause(target: Collection, id: BsonValue): Promise<UpdateOutcome> {
    const found = await target.findOne({ _id: driverValue(id) } as Document, {
      projection: { _id: 1 },
      maxTimeMS: this.maxTimeMs,
    });
    this.options.logger.info('edit.not_saved', { reason: found ? 'conflict' : 'gone' });
    return found ? 'conflict' : 'gone';
  }

  /**
   * Runs a write with the connection's live client, after checking that the
   * connection is not read-only. Server refusals map to WRITE_REFUSED.
   */
  protected async write<T>(
    operation: string,
    connectionId: string,
    work: (client: MongoClient, signal: AbortSignal) => Promise<T>,
    requestId?: string,
    errors: OperationErrors = WRITE_ERRORS,
  ): Promise<T> {
    await this.assertWritable(connectionId);
    return this.options.operations.run(operation, connectionId, work, requestId, errors);
  }

  protected get maxTimeMs(): number {
    return this.options.maxTimeMs ?? DEFAULT_MAX_TIME_MS;
  }

  protected async assertWritable(connectionId: string): Promise<void> {
    const profile = await this.options.profiles.profile(connectionId);
    if (!profile) {
      throw new UserFacingError('NOT_FOUND', 'This connection no longer exists.');
    }
    if (profile.readOnly) {
      this.options.logger.info('edit.refused_read_only');
      throw new UserFacingError(
        'READ_ONLY',
        'This connection is read-only. Turn off "Read-only" in its settings to change data.',
      );
    }
  }

  /**
   * The collection's listing with its options. Users who may only list the
   * collections they can read get the name and type alone, without options.
   */
  private async collectionEntry(
    client: MongoClient,
    database: string,
    collection: string,
  ): Promise<Document> {
    const db = client.db(database);
    let entries: Document[];
    try {
      entries = await db
        .listCollections({ name: collection }, { maxTimeMS: this.maxTimeMs })
        .toArray();
    } catch (error: unknown) {
      if (toBrowseError(error).code !== 'UNAUTHORIZED') throw error;
      entries = await db
        .listCollections(
          { name: collection },
          { nameOnly: true, authorizedCollections: true, maxTimeMS: this.maxTimeMs },
        )
        .toArray();
    }
    const [entry] = entries;
    if (!entry) throw new UserFacingError('NOT_FOUND', 'This collection no longer exists.');
    return entry;
  }

  /**
   * The shard key's fields from the cluster's metadata: empty when the
   * collection is not sharded, null when the user may not read it.
   */
  private async shardKey(client: MongoClient, namespace: string): Promise<string[] | null> {
    try {
      const entry = await client
        .db('config')
        .collection('collections')
        .findOne({ _id: namespace } as Document, {
          projection: { key: 1, unsplittable: 1, dropped: 1 },
          maxTimeMS: this.maxTimeMs,
        });
      // Since 8.0 the metadata also tracks unsharded collections, as unsplittable.
      if (!entry || entry['dropped'] === true || entry['unsplittable'] === true) return [];
      const key = entry['key'] as Document | undefined;
      return key ? Object.keys(key) : [];
    } catch (error: unknown) {
      if (toBrowseError(error).code === 'UNAUTHORIZED') return null;
      throw error;
    }
  }
}
