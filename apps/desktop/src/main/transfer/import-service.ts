// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import {
  BsonDecodeError,
  BsonDocumentSplitter,
  checkCollectionName,
  checkFieldPaths,
  decodeBsonDocument,
  toExtendedJsonText,
  type BsonDocument,
} from '@burrowly/core';
import {
  FILE_FAULT,
  IMPORT_MAX_FIELDS,
  IMPORT_PREVIEW_DOCUMENTS,
  IMPORT_PREVIEW_TEXT_LENGTH,
  ImportInspectTaskSummarySchema,
  ImportTaskSummarySchema,
  JOB_REPORT_MAX_FAILURES,
  type ConflictMode,
  type DataBatch,
  type DataFault,
  type ImportChooseFileResponse,
  type ImportFormat,
  type ImportInspectRequest,
  type ImportInspectResponse,
  type ImportPreviewRequest,
  type ImportPreviewResponse,
  type ImportRead,
  type ImportRunRequest,
  type ImportRunResponse,
  type ImportTaskSummary,
  type JobReport,
} from '@burrowly/shared';
import type { z } from 'zod';
import { checkBatch, type BatchOutcome, type BatchTarget } from '../edit/batch-write';
import type { WriteService } from '../edit/write-service';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import {
  DataHostProcess,
  type DataChild,
  type DataHostOutcome,
  type DataRunHandlers,
} from './data-host-process';
import type { JobControl, JobRunner } from './job-runner';

/*
 * Imports a file into a collection. Main holds the path and the driver; a
 * data host reads the file and sends batches, and every batch is written
 * through the write service, which refuses read-only connections each time.
 * What the renderer holds is a source id, then a preview id: it never names
 * a path, and what runs is what was previewed. Logs hold codes and counts.
 */

/** Files chosen and not yet imported; the oldest goes first. */
const MAX_SOURCES = 8;
/** Long enough to check a large file, and then run what was checked. */
const PREVIEW_LIFETIME_MS = 30 * 60_000;

const FORMAT_BY_EXTENSION = new Map<string, ImportFormat>([
  ['.json', 'json'],
  ['.jsonl', 'json'],
  ['.ndjson', 'json'],
  ['.csv', 'csv'],
  ['.tsv', 'csv'],
  ['.bson', 'bson'],
]);

interface Source {
  path: string;
  size: number;
  modified: number;
}

/** An import as previewed: exactly what runs when the user confirms it. */
interface Preview {
  sourceId: string;
  source: Source;
  connectionId: string;
  database: string;
  collection: string;
  read: ImportRead;
  mode: ConflictMode;
  bypassValidation: boolean;
  expiresAt: number;
}

export interface ImportServiceOptions {
  writes: Pick<WriteService, 'importTarget' | 'writeBatch' | 'cancel'>;
  jobs: Pick<JobRunner, 'start'>;
  /** Shows the native Open dialog; null when cancelled. */
  chooseFile: () => Promise<string | null>;
  /** Starts the data host that reads the file. */
  fork: () => DataChild;
  logger: Logger;
  now?: () => number;
}

/** Changing stored documents is confirmed by the collection's name. */
const changesStored = (mode: ConflictMode) => mode === 'replace' || mode === 'merge';

/** Refuses a mapping before anything runs. The dialog checks too, so this is the last line. */
function assertRead({ format, columns, fields }: ImportRead): void {
  if (format === 'csv' && columns.length === 0) {
    throw new UserFacingError('INVALID_REQUEST', 'Choose at least one column to import.');
  }
  const problems =
    format === 'csv'
      ? checkFieldPaths(columns.map(({ target }) => target))
      : [
          ...checkFieldPaths(fields.map(({ source }) => source)),
          ...checkFieldPaths(fields.map(({ target }) => target)),
        ];
  if (problems.length > 0) {
    throw new UserFacingError('INVALID_REQUEST', 'Two fields clash, or a field name is not valid.');
  }
}

/** A host's refusal of a whole file, in words. It holds a code and numbers, never file contents. */
function fileFailure(ended: Exclude<DataHostOutcome<unknown>, { kind: 'done' }>): UserFacingError {
  if (ended.kind === 'ended') {
    return new UserFacingError('INTERNAL', 'The file could not be read: reading stopped early.');
  }
  const { code } = ended;
  if (code === 'compressed') {
    return new UserFacingError('INVALID_REQUEST', 'This file is compressed. Unpack it first.');
  }
  if (code === 'dumpArchive') {
    return new UserFacingError('INVALID_REQUEST', 'This file is a dump. Use Restore to read it.');
  }
  const reason = code.startsWith(FILE_FAULT) ? code.slice(FILE_FAULT.length) : code;
  return new UserFacingError('INVALID_REQUEST', `The file could not be read (${reason}).`);
}

/** The documents of a batch, decoded. One main cannot read is left out of what is shown. */
function* decodedDocuments(batch: DataBatch): Generator<{ place: number; value: BsonDocument }> {
  const splitter = new BsonDocumentSplitter();
  const pieces = splitter.push(batch.bytes);
  splitter.finish();
  for (const [index, { bytes }] of pieces.entries()) {
    try {
      yield { place: (batch.first ?? 1) + index, value: decodeBsonDocument(bytes) };
    } catch (error: unknown) {
      if (!(error instanceof BsonDecodeError)) throw error;
    }
  }
}

/** Adds a document's field paths to those seen, following documents but not arrays. */
function addFieldPaths(value: BsonDocument, prefix: string, seen: Set<string>): void {
  for (const [name, field] of value.fields) {
    if (seen.size >= IMPORT_MAX_FIELDS) return;
    const path = `${prefix}${name}`;
    if (field.type === 'document' && field.fields.length > 0) {
      addFieldPaths(field, `${path}.`, seen);
    } else {
      seen.add(path);
    }
  }
}

/** A running import's counts, as batches come back. */
class ImportTally {
  written = 0;
  skipped = 0;
  failed = 0;
  /** Sound documents of a check, which writes nothing. */
  checked = 0;
  readonly failures: DataFault[] = [];
  /** Why main ended the run, when it did. */
  stop: { errorCode: string; message: string | null } | undefined;

  get processed(): number {
    return this.written + this.skipped + this.failed + this.checked;
  }

  note(faults: readonly { index: number; code: string }[], first: number): void {
    for (const { index, code } of faults) {
      if (this.failures.length >= JOB_REPORT_MAX_FAILURES) return;
      this.failures.push({ document: first + index, code });
    }
  }

  add(outcome: BatchOutcome, first: number): void {
    this.written += outcome.inserted + outcome.updated;
    this.skipped += outcome.skipped;
    this.failed += outcome.failed;
    this.note(outcome.failures, first);
  }

  report(summary: ImportTaskSummary | undefined): JobReport {
    const fatal = summary?.fatal ?? null;
    const failures = [...this.failures, ...(summary?.failures ?? []), ...(fatal ? [fatal] : [])]
      .sort((a, b) => a.document - b.document)
      .slice(0, JOB_REPORT_MAX_FAILURES);
    return {
      written: this.written,
      skipped: this.skipped,
      failed: this.failed + (summary?.failed ?? 0) + (fatal ? 1 : 0),
      failures,
      withoutId: summary?.withoutId ?? 0,
      errorCode: null,
      message: null,
    };
  }
}

export class ImportService {
  private readonly sources = new Map<string, Source>();
  private readonly previews = new Map<string, Preview>();

  constructor(private readonly options: ImportServiceOptions) {}

  /** Asks the user for a file. Only main ever knows its path. */
  async chooseFile(): Promise<ImportChooseFileResponse> {
    const path = await this.options.chooseFile();
    if (path === null) return { source: null };
    const source = await this.described(path);
    const sourceId = randomUUID();
    this.sources.set(sourceId, source);
    for (const id of this.sources.keys()) {
      if (this.sources.size <= MAX_SOURCES) break;
      this.forget(id);
    }
    return { source: { sourceId, name: basename(path), size: source.size } };
  }

  /** The file's format and what is in its first documents. Reads the file, not the server. */
  async inspect({
    sourceId,
    format,
    delimiter,
    header,
    ownExport,
  }: ImportInspectRequest): Promise<ImportInspectResponse> {
    const source = await this.current(sourceId);
    const fields = new Set<string>();
    const given = format ?? FORMAT_BY_EXTENSION.get(extname(source.path).toLowerCase()) ?? null;
    const ended = await this.hostRun(
      'import-inspect',
      { path: source.path, format: given, delimiter, header, ownExport },
      ImportInspectTaskSummarySchema,
      {
        onBatch: (batch) => {
          for (const { value } of decodedDocuments(batch)) addFieldPaths(value, '', fields);
          return Promise.resolve();
        },
      },
    );
    if (ended.kind !== 'done') throw fileFailure(ended);
    const { summary } = ended;
    return {
      format: summary.format,
      encoding: summary.encoding,
      csv: summary.csv,
      fields: [...fields],
      faults: summary.reading.failures,
      fatal: summary.reading.fatal,
    };
  }

  /**
   * The first documents as they would be written, and what they would go
   * into. Writes nothing, and refuses read-only connections and places an
   * import must not reach. What is kept under the returned id is what runs.
   */
  async preview(request: ImportPreviewRequest): Promise<ImportPreviewResponse> {
    const { sourceId, connectionId, database, collection, read, mode, bypassValidation } = request;
    const target = await this.options.writes.importTarget({ connectionId, database, collection });
    const nameProblem = checkCollectionName(database, collection);
    if (nameProblem === 'system') {
      throw new UserFacingError('INVALID_REQUEST', 'System collections cannot be imported into.');
    }
    if (nameProblem) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        'The server does not take this collection name.',
      );
    }
    if (target.type === 'view') {
      throw new UserFacingError('INVALID_REQUEST', 'Documents cannot be imported into a view.');
    }
    assertRead(read);
    const source = await this.current(sourceId);

    const documents: ImportPreviewResponse['documents'] = [];
    const ended = await this.hostRun(
      'import',
      { path: source.path, read, limit: IMPORT_PREVIEW_DOCUMENTS, stopOnFault: false },
      ImportTaskSummarySchema,
      {
        onBatch: (batch) => {
          for (const { place, value } of decodedDocuments(batch)) {
            if (documents.length >= IMPORT_PREVIEW_DOCUMENTS) break;
            const text = toExtendedJsonText(value, 'extended');
            documents.push({
              document: place,
              text: text.slice(0, IMPORT_PREVIEW_TEXT_LENGTH),
              truncated: text.length > IMPORT_PREVIEW_TEXT_LENGTH,
            });
          }
          return Promise.resolve();
        },
      },
    );
    if (ended.kind !== 'done') throw fileFailure(ended);

    const now = this.now();
    for (const [id, kept] of this.previews) {
      // A new preview of a file replaces the one before: only what was last shown can run.
      if (kept.sourceId === sourceId || kept.expiresAt <= now) this.previews.delete(id);
    }
    const previewId = randomUUID();
    this.previews.set(previewId, {
      sourceId,
      source,
      connectionId,
      database,
      collection,
      read,
      mode,
      bypassValidation,
      expiresAt: now + PREVIEW_LIFETIME_MS,
    });
    const { failures, fatal } = ended.summary;
    return {
      previewId,
      documents,
      faults: failures,
      fatal,
      target,
      needsConfirmation: changesStored(mode),
    };
  }

  /**
   * Starts a previewed import, once, as a job. Replace and merge need the
   * collection's name. A check reads the whole file as the import would and
   * writes nothing, and leaves the preview to run afterwards.
   */
  async run({ previewId, confirmation, check }: ImportRunRequest): Promise<ImportRunResponse> {
    const preview = this.previews.get(previewId);
    if (!preview || preview.expiresAt <= this.now()) {
      this.previews.delete(previewId);
      throw new UserFacingError(
        'INVALID_REQUEST',
        'This preview has expired. Preview the import again.',
      );
    }
    const { connectionId, database, collection, mode } = preview;
    if (!check) {
      if (changesStored(mode) && confirmation !== collection) {
        throw new UserFacingError(
          'INVALID_REQUEST',
          `Type the collection name, ${collection}, to confirm changing stored documents.`,
        );
      }
      this.previews.delete(previewId);
    }
    await this.assertUnchanged(preview.source);
    if (!check) this.sources.delete(preview.sourceId);
    const spec = { kind: check ? 'check' : 'import', connectionId, database, collection } as const;
    const job = this.options.jobs.start(spec, (control) =>
      check ? this.check(preview, control) : this.write(preview, control),
    );
    return { job };
  }

  private async write(preview: Preview, job: JobControl): Promise<JobReport> {
    const { connectionId, database, collection, mode, bypassValidation } = preview;
    const { writes } = this.options;
    const target: BatchTarget = {
      jobId: job.jobId,
      connectionId,
      database,
      collection,
      mode,
      bypassValidation,
    };
    const tally = new ImportTally();
    return this.reading(preview, job, tally, {
      stopOnFault: mode === 'stop',
      stopServer: () => {
        void writes.cancel(job.jobId);
      },
      batch: async (batch, stop) => {
        try {
          const outcome = await writes.writeBatch(target, batch);
          tally.add(outcome, batch.first ?? 1);
          if (outcome.stopped) {
            tally.stop ??= {
              errorCode: mode === 'stop' ? 'CONFLICT' : 'WRITE_REFUSED',
              message: outcome.message,
            };
            stop();
          }
        } catch (error: unknown) {
          tally.stop ??=
            error instanceof UserFacingError
              ? { errorCode: error.code, message: error.message }
              : { errorCode: 'INTERNAL', message: null };
          stop();
        }
      },
    });
  }

  /** Reads what the import would read, and runs each batch through all but the writing. */
  private check(preview: Preview, job: JobControl): Promise<JobReport> {
    const tally = new ImportTally();
    return this.reading(preview, job, tally, {
      stopOnFault: false,
      stopServer: () => undefined,
      batch: (batch) => {
        const failures = checkBatch(batch);
        tally.failed += failures.length;
        tally.checked += batch.documents - failures.length;
        tally.note(failures, batch.first ?? 1);
        return Promise.resolve();
      },
    });
  }

  /** Runs the host over the file, sends its batches on, and sums up how the job ended. */
  private async reading(
    { source, read }: Preview,
    job: JobControl,
    tally: ImportTally,
    work: {
      stopOnFault: boolean;
      stopServer: () => void;
      batch: (batch: DataBatch, stop: () => void) => Promise<void>;
    },
  ): Promise<JobReport> {
    const host = await this.started();
    let bytes = 0;
    const totalBytes = source.size;
    const show = (unreadable = 0) => {
      job.progress({ documents: tally.processed + unreadable, bytes, totalBytes });
    };
    const stop = () => {
      host.cancel();
    };
    const running = host.run(
      'import',
      { path: source.path, read, limit: null, stopOnFault: work.stopOnFault },
      ImportTaskSummarySchema,
      {
        onBatch: async (batch) => {
          await work.batch(batch, stop);
          show();
        },
        onProgress: (progress) => {
          bytes = progress.bytes;
          show();
        },
      },
    );
    const cancel = () => {
      stop();
      work.stopServer();
    };
    if (job.signal.aborted) cancel();
    else job.signal.addEventListener('abort', cancel, { once: true });
    const ended = await running.finally(() => {
      job.signal.removeEventListener('abort', cancel);
    });

    const summary = ended.kind === 'done' ? ended.summary : undefined;
    if (summary) {
      bytes = summary.bytes;
      show(summary.failed);
    }
    return { ...tally.report(summary), ...this.ending(ended, tally, job) };
  }

  /** Why the job ended, if it did not simply reach the end of the file. */
  private ending(
    ended: DataHostOutcome<ImportTaskSummary>,
    tally: ImportTally,
    job: JobControl,
  ): Pick<JobReport, 'errorCode' | 'message'> {
    if (job.signal.aborted) return { errorCode: 'CANCELLED', message: null };
    if (tally.stop) return tally.stop;
    if (ended.kind !== 'done') {
      const message = 'Reading the file stopped unexpectedly. What was written stays written.';
      return { errorCode: 'HOST_ENDED', message };
    }
    const { fatal, stoppedAtFault, failures } = ended.summary;
    if (fatal) {
      const place = fatal.document.toLocaleString('en');
      const message = `The file could not be read past document ${place} (${fatal.code}).`;
      return { errorCode: 'FILE_FAULT', message };
    }
    if (stoppedAtFault) {
      const place = (failures.at(-1)?.document ?? 0).toLocaleString('en');
      return { errorCode: 'FILE_FAULT', message: `Stopped at document ${place}: it is not valid.` };
    }
    return { errorCode: null, message: null };
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private forget(sourceId: string): void {
    this.sources.delete(sourceId);
    for (const [id, preview] of this.previews) {
      if (preview.sourceId === sourceId) this.previews.delete(id);
    }
  }

  /** A file's size and date. Only a regular file can be read to its end. */
  private async described(path: string): Promise<Source> {
    let file;
    try {
      file = await stat(path);
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
      throw new UserFacingError('INVALID_REQUEST', `The file could not be read (${code}).`);
    }
    if (!file.isFile()) {
      throw new UserFacingError('INVALID_REQUEST', 'Only a regular file can be imported.');
    }
    return { path, size: file.size, modified: file.mtimeMs };
  }

  /** The chosen file, as long as it is still the file that was chosen. */
  private async current(sourceId: string): Promise<Source> {
    const source = this.sources.get(sourceId);
    if (!source) {
      throw new UserFacingError('INVALID_REQUEST', 'Choose the file again.');
    }
    await this.assertUnchanged(source);
    return source;
  }

  private async assertUnchanged({ path, size, modified }: Source): Promise<void> {
    const now = await this.described(path);
    if (now.size !== size || now.modified !== modified) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        'The file has changed since it was chosen. Choose it again.',
      );
    }
  }

  private async started(): Promise<DataHostProcess> {
    const { fork, logger } = this.options;
    try {
      return await DataHostProcess.start({ fork, logger });
    } catch {
      throw new UserFacingError('UNAVAILABLE', 'The file could not be opened. Try again.');
    }
  }

  private async hostRun<S>(
    task: string,
    input: unknown,
    summary: z.ZodType<S>,
    handlers: DataRunHandlers,
  ): Promise<DataHostOutcome<S>> {
    const host = await this.started();
    return host.run(task, input, summary, handlers);
  }
}
