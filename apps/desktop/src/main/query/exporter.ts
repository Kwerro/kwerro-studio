// SPDX-License-Identifier: GPL-3.0-or-later

import { rename, rm } from 'node:fs/promises';
import type { AggregationCursor, FindCursor, MongoClient } from 'mongodb';
import { BatchPacker, checkFieldPaths } from '@burrowly/core';
import {
  ExportTaskSummarySchema,
  MAX_CSV_COLUMNS,
  DOCUMENT_FAULT,
  FILE_FAULT,
  type ExportField,
  type ExportProgress,
  type ExportRequest,
  type ExportResponse,
} from '@burrowly/shared';
import { runSource } from '../aggregate/aggregate-service';
import { aggregateRead } from '../aggregate/read-pipeline';
import { queryRejection } from '../browse/browse-errors';
import { PRESERVE_TYPES } from '../browse/browse-service';
import { pageSort } from '../browse/paging';
import type { ReadOperations } from '../browse/read-operations';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import { findRead, findStatement } from '../script/find-statement';
import { namesCurrentOps } from '../shell/password-gate';
import {
  DataHostError,
  DataHostProcess,
  type DataChild,
  type DataHostOutcome,
} from '../transfer/data-host-process';
import { EMPTY_JOB_REPORT, type JobRunner } from '../transfer/job-runner';
import { queryDocument } from './query-documents';

/** An export may read for this long on the server before it gives up. */
const DEFAULT_MAX_TIME_MS = 10 * 60_000;
/** Exports running at once; more are refused until one finishes. */
const MAX_RUNNING = 2;
const BATCH_SIZE = 1_000;
/** The disk may still hold a file a killed host had open, for a moment, on Windows. */
const REMOVE_RETRIES = 3;
const PROGRESS_INTERVAL_MS = 250;

type JobStarter = Pick<JobRunner, 'start'>;

export interface ExporterOptions {
  operations: Pick<ReadOperations, 'run' | 'cancel' | 'passwordGate'>;
  logger: Logger;
  onProgress: (progress: ExportProgress) => void;
  /** Starts the data host that writes the file. */
  fork: () => DataChild;
  /** Lists exports among the jobs. */
  jobs?: JobStarter;
  maxTimeMs?: number;
  now?: () => number;
}

const asError = (error: unknown) => (error instanceof Error ? error : new Error('export failed'));

const removeFile = (path: string) =>
  rm(path, { force: true, maxRetries: REMOVE_RETRIES, retryDelay: 100 });

/** Refuses a mapping before anything runs. The dialog checks too, so this is the last line. */
function assertFields(fields: readonly ExportField[]): void {
  const problems = [
    ...checkFieldPaths(fields.map(({ source }) => source)),
    ...checkFieldPaths(fields.map(({ target }) => target)),
  ];
  if (problems.length > 0) {
    throw new UserFacingError('INVALID_REQUEST', 'Two fields clash, or a field name is not valid.');
  }
}

async function hostStarted(fork: () => DataChild, logger: Logger): Promise<DataHostProcess> {
  try {
    return await DataHostProcess.start({ fork, logger });
  } catch {
    throw new UserFacingError('UNAVAILABLE', 'The export could not start. Try again.');
  }
}

/** What a host's fault means to the user. It holds a code and numbers, never file contents. */
function exportFailure(ended: Exclude<DataHostOutcome<unknown>, { kind: 'done' }>): Error {
  if (ended.kind === 'ended') {
    return new UserFacingError('INTERNAL', 'The export stopped unexpectedly. No file was written.');
  }
  const { code, position } = ended;
  if (code.startsWith(FILE_FAULT)) {
    const reason = code.slice(FILE_FAULT.length);
    return new UserFacingError('INTERNAL', `The file could not be written (${reason}).`);
  }
  if (code.startsWith(DOCUMENT_FAULT)) {
    const reason = code.slice(DOCUMENT_FAULT.length);
    return new UserFacingError('INTERNAL', `A document could not be read (${reason}).`);
  }
  if (code === 'tooManyColumns') {
    return new UserFacingError(
      'INVALID_REQUEST',
      `These documents have more than ${MAX_CSV_COLUMNS.toLocaleString('en')} different fields, too many for CSV. Export as JSON, or project fewer fields.`,
    );
  }
  if (code === 'fieldClash') {
    const document = position?.document ?? 0;
    return new UserFacingError(
      'INVALID_REQUEST',
      `Document ${document.toLocaleString('en')} already has a field by one of the new names.`,
    );
  }
  return new UserFacingError('INTERNAL', `The export failed (${code}).`);
}

/** The documents a query selects, each as raw BSON. */
function findCursor(
  client: MongoClient,
  request: ExportRequest,
  maxTimeMs: number,
  signal: AbortSignal,
): FindCursor<Uint8Array> {
  const { query } = request;
  // A Script-mode find with cursor options carries its statement; main reads it again.
  const scripted = query.script ? findRead(findStatement(query.script), maxTimeMs) : undefined;
  const projection = scripted ? scripted.projection : queryDocument(query.projection, 'projection');
  const skip = scripted?.skip ?? query.skip;
  const limit = scripted?.limit ?? query.limit;
  return client
    .db(request.database)
    .collection(request.collection)
    .find<Uint8Array>(scripted?.filter ?? queryDocument(query.filter, 'filter') ?? {}, {
      ...PRESERVE_TYPES,
      allowDiskUse: true,
      ...scripted?.options,
      raw: true,
      ...(projection && { projection }),
      sort: pageSort(request.sort),
      ...(skip > 0 && { skip }),
      ...(limit > 0 && { limit }),
      batchSize: BATCH_SIZE,
      maxTimeMS: scripted?.maxTimeMS ?? maxTimeMs,
      signal,
    });
}

/**
 * Everything a pipeline outputs, each document as raw BSON. The pipeline is
 * parsed again here, as for `aggregate:run`, and refused if it writes.
 */
function pipelineCursor(
  client: MongoClient,
  request: ExportRequest,
  pipeline: NonNullable<ExportRequest['pipeline']>,
  maxTimeMs: number,
  signal: AbortSignal,
): { cursor: AggregationCursor<Uint8Array>; seesOperations: boolean } {
  const source = runSource(
    client,
    {
      database: request.database,
      collection: request.collection,
      pipeline: pipeline.text,
      script: pipeline.script,
    },
    maxTimeMs,
  );
  const { stages } = source.pipeline;
  const cursor: AggregationCursor<unknown> = aggregateRead(source.target, stages, {
    ...PRESERVE_TYPES,
    allowDiskUse: true,
    ...source.options,
    raw: true,
    batchSize: BATCH_SIZE,
    maxTimeMS: source.maxTimeMS,
    signal,
  });
  return {
    // `raw: true`: the driver hands out each document's bytes, not a parsed document.
    cursor: cursor as AggregationCursor<Uint8Array>,
    seesOperations: namesCurrentOps(stages),
  };
}

/**
 * Writes what a query selects to a file: JSON (an array, one document per
 * line, as relaxed, extended or canonical Extended JSON), CSV or BSON. Main
 * holds the query and the cursor; a data host, one per export, does the
 * decoding, the formatting and the writing, so a large export never slows
 * main. Documents are read as raw BSON and streamed, never all held in
 * memory. The file is written next to the target as `.partial` and renamed
 * when complete, so a cancelled or failed export leaves nothing behind.
 * Reads only; never logs documents or paths.
 */
export class Exporter {
  private running = 0;

  constructor(private readonly options: ExporterOptions) {}

  async export(request: ExportRequest, path: string): Promise<ExportResponse> {
    if (this.running >= MAX_RUNNING) {
      throw new UserFacingError(
        'UNAVAILABLE',
        'Two exports are already running. Wait for one to finish, or cancel it.',
      );
    }
    assertFields(request.fields ?? []);
    this.running++;
    try {
      const { jobs } = this.options;
      return jobs ? await this.asJob(jobs, request, path) : await this.write(request, path);
    } finally {
      this.running--;
    }
  }

  cancel(exportId: string) {
    return this.options.operations.cancel(exportId);
  }

  /** Shows the export among the jobs, where it can also be cancelled. */
  private asJob(jobs: JobStarter, request: ExportRequest, path: string): Promise<ExportResponse> {
    const { connectionId, database, collection, exportId } = request;
    return new Promise((resolve, reject) => {
      const spec = { kind: 'export', connectionId, database, collection } as const;
      try {
        jobs.start(spec, async (job) => {
          job.signal.addEventListener('abort', () => this.cancel(exportId), { once: true });
          try {
            const response = await this.write(request, path, (documents) => {
              job.progress({ documents, bytes: 0 });
            });
            resolve(response);
            return { ...EMPTY_JOB_REPORT, written: response.documents };
          } catch (error: unknown) {
            reject(asError(error));
            throw error;
          }
        });
      } catch (error: unknown) {
        reject(asError(error));
      }
    });
  }

  private async write(
    request: ExportRequest,
    path: string,
    onDocuments?: (documents: number) => void,
  ): Promise<ExportResponse> {
    const partial = `${path}.partial`;
    const rows = `${path}.rows.partial`;
    const { logger } = this.options;
    try {
      const documents = await this.options.operations.run(
        'export',
        request.connectionId,
        async (client, signal) => {
          const maxTimeMs = this.options.maxTimeMs ?? DEFAULT_MAX_TIME_MS;
          const { cursor, seesOperations } = request.pipeline
            ? pipelineCursor(client, request, request.pipeline, maxTimeMs, signal)
            : { cursor: findCursor(client, request, maxTimeMs, signal), seesOperations: false };
          try {
            // A pipeline that names $currentOp waits, as a run of it does, for a password asked.
            return await this.options.operations.passwordGate.readingWhen(seesOperations, () =>
              this.throughHost(cursor, request, partial, rows, signal, onDocuments),
            );
          } catch (error: unknown) {
            throw queryRejection(error) ?? error;
          } finally {
            await cursor.close().catch(() => undefined);
          }
        },
        request.exportId,
      );
      try {
        await rename(partial, path);
      } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
        throw new UserFacingError('INTERNAL', `The file could not be written (${code}).`);
      }
      logger.info('export.completed', { format: request.format, documents });
      return { path, documents };
    } catch (error: unknown) {
      await removeFile(partial);
      throw error;
    } finally {
      await removeFile(rows);
    }
  }

  private progress(exportId: string, onDocuments?: (documents: number) => void) {
    const now = this.options.now ?? Date.now;
    let last = now();
    return (documents: number) => {
      onDocuments?.(documents);
      if (now() - last < PROGRESS_INTERVAL_MS) return;
      last = now();
      this.options.onProgress({ exportId, documents });
    };
  }

  /** Feeds the cursor to a host, as fast as the host takes it, and returns the count. */
  private async throughHost(
    cursor: AsyncIterable<Uint8Array>,
    request: ExportRequest,
    path: string,
    rowsPath: string,
    signal: AbortSignal,
    onDocuments?: (documents: number) => void,
  ): Promise<number> {
    const { format, jsonMode, formulaProtection, fields = [], exportId } = request;
    const { fork, logger } = this.options;
    const host = await hostStarted(fork, logger);
    const report = this.progress(exportId, onDocuments);
    const outcome = host.run(
      'export',
      { path, rowsPath, format, jsonMode, formulaProtection, fields },
      ExportTaskSummarySchema,
      { onProgress: ({ documents }) => report(documents) },
    );
    const stop = () => host.cancel();
    signal.addEventListener('abort', stop, { once: true });
    try {
      const packer = new BatchPacker();
      for await (const bytes of cursor) {
        for (const batch of packer.add(bytes)) await host.send(batch);
      }
      const last = packer.flush();
      if (last) await host.send(last);
      host.endBatches();
    } catch (error: unknown) {
      // A host that ended says why through its outcome. Anything else is the cursor's.
      if (!(error instanceof DataHostError)) {
        host.cancel();
        await outcome;
        throw error;
      }
    } finally {
      signal.removeEventListener('abort', stop);
    }
    const ended = await outcome;
    signal.throwIfAborted();
    if (ended.kind === 'done') return ended.summary.documents;
    throw exportFailure(ended);
  }
}
