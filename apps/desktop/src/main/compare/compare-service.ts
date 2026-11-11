// SPDX-License-Identifier: GPL-3.0-or-later

import { rename, rm } from 'node:fs/promises';
import type { AggregationCursor, Document, Long, MongoClient } from 'mongodb';
import {
  BatchPacker,
  compareBson,
  compareDocuments,
  decodeBsonDocument,
  encodeBsonDocument,
  fieldOf,
  parseCanonical,
  toExtendedJsonText,
  type BsonDocument,
  type BsonValue,
  type CompareOptions,
  type FieldChange,
} from '@burrowly/core';
import {
  COMPARE_ID_MAX_LENGTH,
  COMPARE_KEPT_MAX,
  COMPARES_RUNNING_MAX,
  emptyCompareCounts,
  ExportTaskSummarySchema,
  type CompareCounts,
  type CompareDocumentsResponse,
  type CompareEntry,
  type CompareResultRequest,
  type CompareResultResponse,
  type CompareSide,
  type CompareStartRequest,
  type CompareState,
  type CompareStatus,
  type CompareSummary,
} from '@burrowly/shared';
import { readPipeline, aggregateRead } from '../aggregate/read-pipeline';
import { PRESERVE_TYPES } from '../browse/browse-service';
import { queryRejection, toBrowseError } from '../browse/browse-errors';
import type { ConnectionService } from '../connections/connection-service';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import { queryDocument } from '../query/query-documents';
import { toDriverValue } from '../query/to-driver';
import { DataHostError, DataHostProcess, type DataChild } from '../transfer/data-host-process';
import { EMPTY_JOB_REPORT, type JobRunner } from '../transfer/job-runner';

/*
 * Basic data compare: two sides, each read as an aggregation sorted by
 * `_id`, merged as they stream. Only reads: every pipeline goes through
 * `aggregateRead`, which refuses stages that write. Memory holds one batch
 * per side and the first differences' ids and changed paths, never document
 * values. Logs hold states and counts; never an id, a name or a value.
 */

/** Server-side limit on each side's read; a compare of millions of documents fits. */
const DEFAULT_MAX_TIME_MS = 30 * 60 * 1000;
const BATCH_SIZE = 1000;
const PROGRESS_INTERVAL_MS = 250;
/** Finished compares kept for their tab; the oldest go first. */
const KEEP_FINISHED = 5;
/** Simple collation, so `_id`s sort by BSON order whatever the collection's default. */
const SIMPLE = { locale: 'simple' } as const;

export interface CompareServiceOptions {
  sessions: Pick<ConnectionService, 'client'>;
  jobs: Pick<JobRunner, 'start'>;
  logger: Logger;
  /** Sends `compare:progress`. */
  send: (summary: CompareSummary) => void;
  maxTimeMs?: number;
  now?: () => number;
  /** Starts a data host, which writes an export's file (main never writes it itself). */
  fork?: () => DataChild;
  /** Shows the Save dialog for an export of differences; null when cancelled. */
  saveFile?: (name: string) => Promise<string | null>;
}

/** A difference as the export file holds it, with both documents as they were read. */
type Difference = {
  status: CompareStatus;
  id: BsonValue;
  left?: BsonDocument;
  right?: BsonDocument;
  changes: FieldChange[];
};

const text = (value: string): BsonValue => ({ type: 'string', value });

/** One record of the export: `{ _id, status, left?, right?, changes? }`. */
export function differenceRecord({ status, id, left, right, changes }: Difference): BsonDocument {
  return {
    type: 'document',
    fields: [
      ['_id', id],
      ['status', text(status)],
      ...(left ? ([['left', left]] as [string, BsonValue][]) : []),
      ...(right ? ([['right', right]] as [string, BsonValue][]) : []),
      ...(changes.length > 0
        ? ([
            [
              'changes',
              {
                type: 'array',
                items: changes.map((change): BsonValue => ({
                  type: 'document',
                  fields: [
                    ['path', { type: 'array', items: change.path.map(text) }],
                    ['change', text(change.change)],
                  ],
                })),
              },
            ],
          ] as [string, BsonValue][])
        : []),
    ],
  };
}

/** A difference kept: the `_id` and, when changed, the paths that differ. */
interface Kept extends CompareEntry {
  key: BsonValue;
}

interface Run {
  request: CompareStartRequest;
  jobId: string;
  state: CompareState;
  counts: CompareCounts;
  kept: Kept[];
  error: CompareSummary['error'];
  lastSent: number;
  /** An export's run: its progress shows through its job, not as the compare's. */
  silent?: boolean;
}

/** A side's document as read: its bytes, its `_id` and (once needed) the whole of it. */
interface Read {
  bytes: Uint8Array;
  id: BsonValue;
  document: BsonDocument;
}

/** The stages a side runs, before compare's own sort. Parsing errors give positions, never text. */
export function sideStages(side: CompareSide): Document[] {
  if (side.pipeline !== undefined) return [...readPipeline(side.pipeline).stages];
  const query = side.query;
  if (!query) return [];
  const filter = queryDocument(query.filter, 'filter');
  const sort = queryDocument(query.sort, 'sort');
  const projection = queryDocument(query.projection, 'projection');
  return [
    ...(filter ? [{ $match: filter }] : []),
    ...(sort ? [{ $sort: sort }] : []),
    ...(query.skip > 0 ? [{ $skip: query.skip }] : []),
    ...(query.limit > 0 ? [{ $limit: query.limit }] : []),
    ...(projection ? [{ $project: projection }] : []),
  ];
}

class CompareStop extends Error {
  constructor(
    readonly code: 'NO_ID' | 'DUPLICATE_ID' | 'OUT_OF_ORDER',
    message: string,
  ) {
    super(message);
    this.name = 'CompareStop';
  }
}

const sideName = (side: 'left' | 'right') => (side === 'left' ? 'the left side' : 'the right side');

/** Reads one side in `_id` order, checking that order as it goes. */
export class SideReader {
  private previous: BsonValue | undefined;
  /** The server's id for the cursor, kept: an abort resets the driver's to 0 without killing it. */
  private serverId: Long | undefined;
  /** Read to its end: the server has closed it. */
  private ended = false;

  constructor(
    private readonly cursor: AggregationCursor,
    private readonly side: 'left' | 'right',
    private readonly client: MongoClient,
  ) {}

  async next(): Promise<Read | null> {
    const raw = (await this.cursor.next()) as unknown as Uint8Array | null;
    const id = this.cursor.id;
    if (id && !id.isZero()) this.serverId = id;
    if (raw === null) {
      this.ended = true;
      return null;
    }
    const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    const document = decodeBsonDocument(bytes);
    const key = fieldOf(document, '_id');
    if (key === undefined) {
      throw new CompareStop(
        'NO_ID',
        `A document on ${sideName(this.side)} has no _id, so it cannot be matched. Keep _id in the projection or the pipeline.`,
      );
    }
    if (this.previous !== undefined) {
      const order = compareBson(this.previous, key);
      if (order === 0) {
        throw new CompareStop(
          'DUPLICATE_ID',
          `Two documents on ${sideName(this.side)} have the same _id, so they cannot be matched.`,
        );
      }
      if (order > 0) {
        throw new CompareStop(
          'OUT_OF_ORDER',
          `The server returned ${sideName(this.side)} in another order than expected, so the compare stopped rather than report wrong differences.`,
        );
      }
    }
    this.previous = key;
    return { bytes, id: key, document };
  }

  /**
   * Closes the cursor on the server. Once its signal has aborted, the driver
   * closes it locally without telling the server, so the cursor is killed
   * by id (a literal killCursors, which only frees the server's cursor).
   */
  async close(): Promise<void> {
    const { db, collection } = this.cursor.namespace;
    await this.cursor.close().catch(() => undefined);
    const id = this.serverId;
    if (this.ended || id === undefined || collection === undefined) return;
    // Not found when the server had already ended it: nothing to undo.
    await this.client
      .db(db)
      .command({ killCursors: collection, cursors: [id] })
      .catch(() => undefined);
  }
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && Buffer.compare(a, b) === 0;

/**
 * Compares two collections or query results by `_id`. Each compare runs as
 * a job (kind `compare`), so it shows in the job list, outlives a window
 * reload and stops with `jobs:cancel` or on quit.
 */
export class CompareService {
  private readonly runs = new Map<string, Run>();
  private readonly now: () => number;

  constructor(private readonly options: CompareServiceOptions) {
    this.now = options.now ?? Date.now;
  }

  start(request: CompareStartRequest): { jobId: string } {
    const { compareId, left, right } = request;
    if (this.runs.has(compareId)) {
      throw new UserFacingError('INVALID_REQUEST', 'This compare has already started.');
    }
    const running = [...this.runs.values()].filter((run) => run.state === 'running').length;
    if (running >= COMPARES_RUNNING_MAX) {
      throw new UserFacingError(
        'UNAVAILABLE',
        `${COMPARES_RUNNING_MAX} compares are running. Wait for one to finish.`,
      );
    }
    // Checked now, so a query that does not parse is refused before anything runs.
    const stages = { left: sideStages(left), right: sideStages(right) };
    const clients = { left: this.client(left), right: this.client(right) };
    const run: Run = {
      request,
      jobId: '',
      state: 'running',
      counts: { ...emptyCompareCounts },
      kept: [],
      error: null,
      lastSent: 0,
    };
    const job = this.options.jobs.start(
      {
        kind: 'compare',
        connectionId: left.connectionId,
        database: left.database,
        collection: left.collection,
      },
      async (control) => {
        await this.merge(run, clients, stages, control.signal, (documents) =>
          control.progress({ documents, bytes: 0 }),
        );
        return {
          ...EMPTY_JOB_REPORT,
          ...(run.error && { errorCode: run.error.code, message: run.error.message }),
        };
      },
    );
    run.jobId = job.jobId;
    this.runs.set(compareId, run);
    this.forgetOldest();
    this.options.logger.info('compare.started', {
      sides: [left, right].map((side) =>
        side.pipeline !== undefined ? 'pipeline' : side.query ? 'query' : 'collection',
      ),
      connections: left.connectionId === right.connectionId ? 1 : 2,
    });
    return { jobId: job.jobId };
  }

  result({ compareId, status, offset, limit }: CompareResultRequest): CompareResultResponse {
    const run = this.run(compareId);
    const kept = status ? run.kept.filter((entry) => entry.status === status) : run.kept;
    return {
      summary: this.summary(compareId, run),
      entries: kept.slice(offset, offset + limit).map(({ key: _key, ...entry }) => entry),
      total: kept.length,
    };
  }

  /** Both sides' document of one `_id`, read again now, with what differs. */
  async documents(compareId: string, idText: string): Promise<CompareDocumentsResponse> {
    const run = this.run(compareId);
    let id: BsonValue;
    try {
      id = parseCanonical(idText);
    } catch {
      throw new UserFacingError('INVALID_REQUEST', 'This _id is not valid Extended JSON.');
    }
    const options = run.request.options;
    const [left, right] = await Promise.all(
      (['left', 'right'] as const).map((side) => this.readOne(run.request[side], id)),
    );
    const diff =
      left && right
        ? compareDocuments(left, right, options)
        : { changes: [] as FieldChange[], more: 0 };
    const status: CompareStatus | 'same' = !left
      ? right
        ? 'added'
        : 'same'
      : !right
        ? 'removed'
        : diff.changes.length > 0
          ? 'changed'
          : 'same';
    const was = run.kept.find((entry) => entry.id === idText);
    const changedSince =
      !was ||
      was.status !== status ||
      JSON.stringify(was.changes) !== JSON.stringify(diff.changes) ||
      was.more !== diff.more;
    return {
      left: left ? toExtendedJsonText(left, 'canonical') : null,
      right: right ? toExtendedJsonText(right, 'canonical') : null,
      changes: diff.changes,
      more: diff.more,
      changedSince,
    };
  }

  /**
   * Runs a compare again, writing every difference (not only those kept)
   * with both documents to a file the user picks. The data host writes it
   * as canonical Extended JSON, readable by the user only; a stopped or
   * failed export leaves no file. Resolves null when the user cancels.
   */
  async export(compareId: string): Promise<{ jobId: string | null }> {
    const known = this.run(compareId);
    const { fork, saveFile } = this.options;
    if (!fork || !saveFile) throw new UserFacingError('UNAVAILABLE', 'Export is not available.');
    const { left, right } = known.request;
    const stages = { left: sideStages(left), right: sideStages(right) };
    const clients = { left: this.client(left), right: this.client(right) };
    const path = await saveFile(`${left.collection}-${right.collection}-differences`);
    if (path === null) return { jobId: null };
    const run: Run = {
      request: known.request,
      jobId: '',
      state: 'running',
      counts: { ...emptyCompareCounts },
      kept: [],
      error: null,
      lastSent: 0,
      silent: true,
    };
    const job = this.options.jobs.start(
      {
        kind: 'compare',
        connectionId: left.connectionId,
        database: left.database,
        collection: left.collection,
      },
      async (control) => {
        const written = await this.writeDifferences(
          fork,
          path,
          run,
          clients,
          stages,
          control.signal,
          (documents) => control.progress({ documents, bytes: 0 }),
        );
        return { ...EMPTY_JOB_REPORT, written };
      },
    );
    this.options.logger.info('compare.export_started');
    return { jobId: job.jobId };
  }

  private async writeDifferences(
    fork: () => DataChild,
    path: string,
    run: Run,
    clients: { left: MongoClient; right: MongoClient },
    stages: { left: Document[]; right: Document[] },
    signal: AbortSignal,
    onRead: (documents: number) => void,
  ): Promise<number> {
    const partial = `${path}.partial`;
    const rows = `${path}.rows.partial`;
    let host: DataHostProcess;
    try {
      host = await DataHostProcess.start({ fork, logger: this.options.logger });
    } catch {
      throw new UserFacingError('UNAVAILABLE', 'The export could not start. Try again.');
    }
    const outcome = host.run(
      'export',
      {
        path: partial,
        rowsPath: rows,
        format: 'json',
        jsonMode: 'canonical',
        formulaProtection: false,
        fields: [],
      },
      ExportTaskSummarySchema,
      {},
    );
    const stop = () => host.cancel();
    signal.addEventListener('abort', stop, { once: true });
    const packer = new BatchPacker();
    let written = 0;
    try {
      // The merge's own errors end up in run.error; a host that ended says why in its outcome.
      await this.merge(run, clients, stages, signal, onRead, async (difference) => {
        written += 1;
        for (const batch of packer.add(encodeBsonDocument(differenceRecord(difference)))) {
          await host.send(batch);
        }
      });
      if (run.state !== 'succeeded') {
        host.cancel();
        await outcome;
        signal.throwIfAborted();
        throw new UserFacingError('DATABASE_ERROR', run.error?.message ?? 'The compare stopped.');
      }
      const last = packer.flush();
      if (last) await host.send(last);
      host.endBatches();
      const ended = await outcome;
      if (ended.kind !== 'done') {
        throw new UserFacingError('INTERNAL', 'The file could not be written. No file was kept.');
      }
      await rename(partial, path);
      this.options.logger.info('compare.exported', { differences: written });
      return written;
    } catch (error: unknown) {
      if (!(error instanceof DataHostError) && !(error instanceof UserFacingError)) host.cancel();
      await rm(partial, { force: true }).catch(() => undefined);
      throw error instanceof DataHostError
        ? new UserFacingError('INTERNAL', 'The export stopped unexpectedly. No file was kept.')
        : error;
    } finally {
      signal.removeEventListener('abort', stop);
      await rm(rows, { force: true }).catch(() => undefined);
    }
  }

  private run(compareId: string): Run {
    const run = this.runs.get(compareId);
    if (!run)
      throw new UserFacingError('NOT_FOUND', 'This compare is no longer kept. Run it again.');
    return run;
  }

  private client(side: CompareSide): MongoClient {
    const client = this.options.sessions.client(side.connectionId);
    if (!client) throw new UserFacingError('NOT_CONNECTED', 'Connect both sides first.');
    return client;
  }

  private cursor(
    client: MongoClient,
    side: CompareSide,
    stages: Document[],
    signal: AbortSignal,
  ): AggregationCursor {
    return aggregateRead(
      client.db(side.database).collection(side.collection),
      [...stages, { $sort: { _id: 1 } }],
      {
        ...PRESERVE_TYPES,
        raw: true,
        allowDiskUse: true,
        collation: SIMPLE,
        batchSize: BATCH_SIZE,
        maxTimeMS: this.options.maxTimeMs ?? DEFAULT_MAX_TIME_MS,
        comment: 'burrowly-compare',
        signal,
      },
    );
  }

  private async readOne(side: CompareSide, id: BsonValue): Promise<BsonDocument | null> {
    const client = this.client(side);
    const cursor = aggregateRead(
      client.db(side.database).collection(side.collection),
      [...sideStages(side), { $match: { _id: toDriverValue(id) } }, { $limit: 1 }],
      { ...PRESERVE_TYPES, raw: true, allowDiskUse: true, collation: SIMPLE, maxTimeMS: 60_000 },
    );
    try {
      const raw = (await cursor.next()) as unknown as Uint8Array | null;
      return raw ? decodeBsonDocument(raw instanceof Uint8Array ? raw : new Uint8Array(raw)) : null;
    } catch (error: unknown) {
      throw queryRejection(error) ?? toBrowseError(error);
    } finally {
      await cursor.close().catch(() => undefined);
    }
  }

  private async merge(
    run: Run,
    clients: { left: MongoClient; right: MongoClient },
    stages: { left: Document[]; right: Document[] },
    signal: AbortSignal,
    onRead: (documents: number) => void,
    onDifference?: (difference: Difference) => Promise<void>,
  ): Promise<void> {
    const { left: leftSide, right: rightSide, options } = run.request;
    const compareOptions: CompareOptions = options;
    const leftReader = new SideReader(
      this.cursor(clients.left, leftSide, stages.left, signal),
      'left',
      clients.left,
    );
    const rightReader = new SideReader(
      this.cursor(clients.right, rightSide, stages.right, signal),
      'right',
      clients.right,
    );
    const counts = run.counts;
    const keep = (entry: Omit<Kept, 'id'>) => {
      if (run.kept.length >= COMPARE_KEPT_MAX) return;
      const id = toExtendedJsonText(entry.key, 'canonical');
      // An _id too large to send back is counted, not listed.
      if (id.length <= COMPARE_ID_MAX_LENGTH) run.kept.push({ ...entry, id });
    };
    try {
      let left = await leftReader.next();
      let right = await rightReader.next();
      if (left) counts.left += 1;
      if (right) counts.right += 1;
      while (left || right) {
        signal.throwIfAborted();
        const order = !right ? -1 : !left ? 1 : compareBson(left.id, right.id);
        if (order < 0 && left) {
          counts.removed += 1;
          keep({ key: left.id, status: 'removed', changes: [], more: 0 });
          await onDifference?.({
            status: 'removed',
            id: left.id,
            left: left.document,
            changes: [],
          });
          left = await leftReader.next();
          if (left) counts.left += 1;
        } else if (order > 0 && right) {
          counts.added += 1;
          keep({ key: right.id, status: 'added', changes: [], more: 0 });
          await onDifference?.({
            status: 'added',
            id: right.id,
            right: right.document,
            changes: [],
          });
          right = await rightReader.next();
          if (right) counts.right += 1;
        } else if (left && right) {
          // The same bytes are the same document; only others are looked into.
          const diff = sameBytes(left.bytes, right.bytes)
            ? { changes: [], more: 0 }
            : compareDocuments(left.document, right.document, compareOptions);
          if (diff.changes.length === 0) {
            counts.same += 1;
          } else {
            counts.changed += 1;
            keep({ key: left.id, status: 'changed', changes: diff.changes, more: diff.more });
            await onDifference?.({
              status: 'changed',
              id: left.id,
              left: left.document,
              right: right.document,
              changes: diff.changes,
            });
          }
          left = await leftReader.next();
          right = await rightReader.next();
          if (left) counts.left += 1;
          if (right) counts.right += 1;
        }
        onRead(counts.left + counts.right);
        this.progress(run);
      }
      run.state = 'succeeded';
    } catch (error: unknown) {
      if (signal.aborted) {
        run.state = 'cancelled';
      } else {
        run.state = 'failed';
        const failure =
          error instanceof CompareStop
            ? { code: error.code, message: error.message }
            : (() => {
                const userError = queryRejection(error) ?? toBrowseError(error);
                return { code: userError.code, message: userError.message };
              })();
        run.error = failure;
      }
    } finally {
      await Promise.all([leftReader.close(), rightReader.close()]);
      const { added, removed, changed, same } = counts;
      this.options.logger.info('compare.finished', {
        state: run.state,
        added,
        removed,
        changed,
        same,
        ...(run.error && { code: run.error.code }),
      });
      this.send(run);
    }
  }

  private summary(compareId: string, run: Run): CompareSummary {
    return {
      compareId,
      jobId: run.jobId,
      state: run.state,
      counts: { ...run.counts },
      kept: run.kept.length,
      error: run.error,
    };
  }

  private progress(run: Run): void {
    const now = this.now();
    if (now - run.lastSent < PROGRESS_INTERVAL_MS) return;
    this.send(run);
  }

  private send(run: Run): void {
    run.lastSent = this.now();
    if (run.silent) return;
    this.options.send(this.summary(run.request.compareId, run));
  }

  private forgetOldest(): void {
    const finished = [...this.runs.entries()].filter(([, run]) => run.state !== 'running');
    const extra = finished.length - KEEP_FINISHED;
    for (const [compareId] of finished.slice(0, Math.max(0, extra))) this.runs.delete(compareId);
  }
}
