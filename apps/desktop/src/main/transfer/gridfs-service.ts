// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { rename, rm, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { BSON, Binary, ObjectId, type Document } from 'mongodb';
import {
  BatchPacker,
  BsonDocumentSplitter,
  GRIDFS_CHUNK_SIZE,
  GRIDFS_MAX_CHUNK,
  decodeGridfsPiece,
  encodeGridfsPiece,
  imageType,
} from '@burrowly/core';
import {
  GRIDFS_PREVIEW_IMAGE_BYTES,
  GRIDFS_PREVIEW_TEXT_BYTES,
  GridfsDownloadTaskSummarySchema,
  GridfsUploadTaskSummarySchema,
  type GridfsChooseFileResponse,
  type GridfsDownloadRequest,
  type GridfsJobResponse,
  type GridfsPreviewRequest,
  type GridfsPreviewResponse,
  type GridfsUploadRequest,
  type JobReport,
} from '@burrowly/shared';
import type { ReadOperations } from '../browse/read-operations';
import type { GridfsTarget, WriteService } from '../edit/write-service';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import { queryDocument } from '../query/query-documents';
import { DataHostError, DataHostProcess, type DataChild } from './data-host-process';
import { EMPTY_JOB_REPORT, type JobControl, type JobRunner } from './job-runner';

/*
 * GridFS uploads and downloads, as jobs through a data host, and previews.
 * Main keeps the driver and checks every chunk against the file's document;
 * the host only reads or writes the file, whose path never leaves main.
 *
 * - Download: the chunks are read in order and each is checked (its number,
 *   and its size against the file's chunk size and length) before its bytes
 *   go to the host, which writes `<file>.partial`; it is renamed only once
 *   every byte arrived. A damaged file, a failure or Stop removes it.
 * - Upload: the host reads the file in pieces of 255 KiB; main writes them
 *   as chunks through WriteService, batch by batch, then the file's document
 *   last. A failure or Stop removes the chunks already written, so nothing
 *   of a partial file is left in the bucket.
 *
 * Logs name the operation and counts, never a file name, path or bucket.
 */

const MAX_TIME_MS = 30_000;
/** Chosen files kept for upload; older ones are forgotten. */
const MAX_SOURCES = 20;

export interface GridfsServiceOptions {
  operations: ReadOperations;
  writes: Pick<
    WriteService,
    'gridfsPrepare' | 'gridfsChunks' | 'gridfsFile' | 'gridfsAbandon' | 'cancel' | 'killOperations'
  >;
  jobs: Pick<JobRunner, 'start'>;
  fork: () => DataChild;
  logger: Logger;
  chooseFile: () => Promise<string | null>;
  chooseTarget: (filename: string) => Promise<string | null>;
}

interface Source {
  path: string;
  size: number;
  modified: number;
}

/** A file's document, as much as the bytes need. */
interface StoredFile {
  id: unknown;
  length: number;
  chunkSize: number;
  filename: string;
}

/** The pieces of a host's batch, each decoded; anything else is the host's fault. */
function piecesOf(bytes: Uint8Array) {
  const splitter = new BsonDocumentSplitter();
  const documents = splitter.push(bytes);
  splitter.finish();
  return documents.map((piece) => decodeGridfsPiece(piece.bytes));
}

function fileIdOf(text: string): unknown {
  try {
    return BSON.EJSON.parse(text, { relaxed: false }) as unknown;
  } catch {
    throw new UserFacingError('INVALID_REQUEST', 'The file id is not valid.');
  }
}

function count(value: unknown): number | undefined {
  const number =
    typeof value === 'number'
      ? value
      : value && typeof value === 'object' && 'valueOf' in value
        ? Number(value.valueOf())
        : undefined;
  return number !== undefined && Number.isSafeInteger(number) && number >= 0 ? number : undefined;
}

/** The stored file's length and chunk size, refused when they cannot be trusted. */
function storedFile(document: Document | null): StoredFile {
  if (!document) throw new UserFacingError('NOT_FOUND', 'This file no longer exists.');
  const length = count(document['length']);
  const chunkSize = count(document['chunkSize']);
  if (
    length === undefined ||
    chunkSize === undefined ||
    chunkSize < 1 ||
    chunkSize > GRIDFS_MAX_CHUNK
  ) {
    throw new UserFacingError(
      'INVALID_REQUEST',
      'This file’s document is damaged: its length or chunk size is wrong.',
    );
  }
  const filename = typeof document['filename'] === 'string' ? document['filename'] : '';
  return { id: document['_id'], length, chunkSize, filename };
}

/** Checks the chunks of a file as they are read: in order, each the size its place says. */
class ChunkCheck {
  private next = 0;
  private bytes = 0;
  constructor(private readonly file: StoredFile) {}

  take(chunk: Document): Uint8Array {
    const n = count(chunk['n']);
    const data: unknown = chunk['data'];
    const bytes = data instanceof Binary ? new Uint8Array(data.buffer) : undefined;
    const expected = Math.min(this.file.chunkSize, this.file.length - this.bytes);
    if (n !== this.next || !bytes || bytes.length !== expected || expected <= 0) {
      throw new UserFacingError(
        'INVALID_RESPONSE',
        'This file is damaged: its chunks do not match its length. Nothing was saved.',
      );
    }
    this.next += 1;
    this.bytes += bytes.length;
    return bytes;
  }

  finish(): void {
    if (this.bytes !== this.file.length) {
      throw new UserFacingError(
        'INVALID_RESPONSE',
        'This file is damaged: some of its chunks are missing. Nothing was saved.',
      );
    }
  }
}

/** After Stop, whatever ended the job, it was stopped. */
function stoppedOr(job: JobControl, error: unknown): unknown {
  return job.signal.aborted
    ? new UserFacingError('CANCELLED', 'Stopped. Nothing of the file was kept.')
    : error;
}

async function removeFile(path: string): Promise<void> {
  await rm(path, { force: true }).catch(() => undefined);
}

export class GridfsService {
  private readonly sources = new Map<string, Source>();

  constructor(private readonly options: GridfsServiceOptions) {}

  /** Asks the user for a file to upload. Only main ever knows its path. */
  async chooseFile(): Promise<GridfsChooseFileResponse> {
    const path = await this.options.chooseFile();
    if (path === null) return { source: null };
    const found = await stat(path).catch(() => null);
    if (!found?.isFile())
      throw new UserFacingError('INVALID_REQUEST', 'Choose a file, not a folder.');
    const sourceId = randomUUID();
    this.sources.set(sourceId, { path, size: found.size, modified: found.mtimeMs });
    for (const id of this.sources.keys()) {
      if (this.sources.size <= MAX_SOURCES) break;
      this.sources.delete(id);
    }
    return { source: { sourceId, name: basename(path), size: found.size } };
  }

  /** Starts an upload of a chosen file into a bucket. Refused on read-only connections. */
  async upload(request: GridfsUploadRequest): Promise<GridfsJobResponse> {
    const source = this.sources.get(request.sourceId);
    if (!source) {
      throw new UserFacingError('INVALID_REQUEST', 'Choose the file again: it is no longer known.');
    }
    const now = await stat(source.path).catch(() => null);
    if (!now || now.size !== source.size || now.mtimeMs !== source.modified) {
      throw new UserFacingError(
        'INVALID_REQUEST',
        'The file has changed since it was chosen. Choose it again.',
      );
    }
    const metadata = request.metadata?.trim()
      ? queryDocument(request.metadata, 'filter')
      : undefined;
    const target: GridfsTarget = {
      connectionId: request.connectionId,
      database: request.database,
      bucket: request.bucket,
    };
    await this.options.writes.gridfsPrepare(target);
    const job = this.options.jobs.start(
      {
        kind: 'gridfsUpload',
        connectionId: request.connectionId,
        database: request.database,
        collection: `${request.bucket}.files`,
      },
      (control) => this.runUpload(control, target, source, request.filename, metadata),
    );
    return { job };
  }

  private async runUpload(
    job: JobControl,
    target: GridfsTarget,
    source: Source,
    filename: string,
    metadata: Document | undefined,
  ): Promise<JobReport> {
    const { writes, logger } = this.options;
    const fileId = new ObjectId();
    const written = { ...target, jobId: job.jobId };
    let pieces = 0;
    let bytes = 0;
    let finished = false;
    const host = await this.started();
    const stop = () => {
      host.cancel();
      void writes
        .killOperations(target.connectionId, `burrowly-gridfs:${job.jobId}`)
        .catch(() => undefined);
    };
    if (job.signal.aborted) stop();
    else job.signal.addEventListener('abort', stop, { once: true });
    try {
      const ended = await host.run(
        'gridfs-upload',
        { path: source.path, chunkSize: GRIDFS_CHUNK_SIZE, size: source.size },
        GridfsUploadTaskSummarySchema,
        {
          onBatch: async (batch) => {
            const chunks = piecesOf(batch.bytes).map(({ n, data }) => {
              const expected = Math.min(GRIDFS_CHUNK_SIZE, source.size - bytes);
              if (n !== pieces || data.length !== expected) {
                throw new UserFacingError(
                  'INVALID_RESPONSE',
                  'The file changed while it was read.',
                );
              }
              pieces += 1;
              bytes += data.length;
              return { _id: new ObjectId(), files_id: fileId, n, data: new Binary(data) };
            });
            await writes.gridfsChunks(written, chunks);
            job.progress({ documents: pieces, bytes, totalBytes: source.size });
          },
        },
      );
      job.signal.throwIfAborted();
      if (ended.kind !== 'done' || ended.summary.bytes !== bytes || bytes !== source.size) {
        throw new UserFacingError(
          'INTERNAL',
          'The file could not be read to its end. Nothing of it was kept.',
        );
      }
      await writes.gridfsFile(written, {
        _id: fileId,
        length: bytes,
        chunkSize: GRIDFS_CHUNK_SIZE,
        uploadDate: new Date(),
        filename,
        ...(metadata && { metadata }),
      });
      finished = true;
      logger.info('gridfs.uploaded', { chunks: pieces, bytes });
      return { ...EMPTY_JOB_REPORT, written: 1 };
    } catch (error: unknown) {
      throw stoppedOr(job, error);
    } finally {
      job.signal.removeEventListener('abort', stop);
      if (!finished) {
        // Whatever stopped it, no chunk of a file without its document stays behind.
        await writes.gridfsAbandon(target, fileId).catch((error: unknown) => {
          logger.warn('gridfs.abandon_failed', {
            code: error instanceof UserFacingError ? error.code : 'unknown',
          });
        });
      }
    }
  }

  /** Saves one file, after main's Save dialog, as a job. Works on read-only connections. */
  async download(request: GridfsDownloadRequest): Promise<GridfsJobResponse> {
    const file = await this.findFile(request);
    const path = await this.options.chooseTarget(file.filename);
    if (path === null) return { job: null };
    const job = this.options.jobs.start(
      {
        kind: 'gridfsDownload',
        connectionId: request.connectionId,
        database: request.database,
        collection: `${request.bucket}.files`,
      },
      (control) => this.runDownload(control, request, file, path),
    );
    return { job };
  }

  private async runDownload(
    job: JobControl,
    request: GridfsDownloadRequest,
    file: StoredFile,
    path: string,
  ): Promise<JobReport> {
    const partial = `${path}.partial`;
    const host = await this.started();
    try {
      const outcome = host.run(
        'gridfs-download',
        { path: partial, length: file.length },
        GridfsDownloadTaskSummarySchema,
        {
          onProgress: ({ bytes }) => {
            job.progress({ documents: 0, bytes, totalBytes: file.length });
          },
        },
      );
      const stop = () => host.cancel();
      job.signal.addEventListener('abort', stop, { once: true });
      try {
        await this.options.operations.run(
          'gridfs_download',
          request.connectionId,
          async (client, signal) => {
            const cursor = client
              .db(request.database)
              .collection(`${request.bucket}.chunks`)
              .find({ files_id: { $eq: file.id } }, { sort: { n: 1 }, batchSize: 8, signal });
            const check = new ChunkCheck(file);
            const packer = new BatchPacker();
            try {
              let n = 0;
              for await (const chunk of cursor) {
                const bytes = check.take(chunk);
                for (const batch of packer.add(encodeGridfsPiece(n, bytes))) await host.send(batch);
                n += 1;
              }
              check.finish();
              const last = packer.flush();
              if (last) await host.send(last);
              host.endBatches();
            } finally {
              await cursor.close().catch(() => undefined);
            }
          },
        );
      } catch (error: unknown) {
        host.cancel();
        await outcome;
        throw error instanceof DataHostError
          ? new UserFacingError('INTERNAL', 'Saving stopped.')
          : error;
      } finally {
        job.signal.removeEventListener('abort', stop);
      }
      const ended = await outcome;
      job.signal.throwIfAborted();
      if (ended.kind !== 'done' || ended.summary.bytes !== file.length) {
        throw new UserFacingError('INTERNAL', 'The file could not be written. Nothing was saved.');
      }
      await rename(partial, path);
      this.options.logger.info('gridfs.downloaded', { bytes: file.length });
      return { ...EMPTY_JOB_REPORT, written: 1 };
    } catch (error: unknown) {
      await removeFile(partial);
      throw stoppedOr(job, error);
    }
  }

  /**
   * The start of a file, to show without saving it: an image (PNG, JPEG,
   * GIF, WebP, known by its first bytes) up to 4 MB, else text that reads as
   * UTF-8, up to 256 KiB. Read in main, bounded; checked like a download.
   */
  async preview(request: GridfsPreviewRequest): Promise<GridfsPreviewResponse> {
    const file = await this.findFile(request);
    if (file.length === 0) return { kind: 'none', reason: 'empty' };
    return this.options.operations.run(
      'gridfs_preview',
      request.connectionId,
      async (client, signal) => {
        const chunks = client.db(request.database).collection(`${request.bucket}.chunks`);
        /** The file's first bytes, from its first chunk, each chunk checked. */
        const read = async (limit: number): Promise<Uint8Array> => {
          const check = new ChunkCheck(file);
          const cursor = chunks.find(
            { files_id: { $eq: file.id } },
            { sort: { n: 1 }, limit: Math.ceil(limit / file.chunkSize), signal },
          );
          const parts: Uint8Array[] = [];
          let total = 0;
          try {
            for await (const chunk of cursor) {
              const bytes = check.take(chunk);
              parts.push(bytes);
              total += bytes.length;
              if (total >= limit) break;
            }
          } finally {
            await cursor.close().catch(() => undefined);
          }
          const joined = new Uint8Array(Math.min(total, limit));
          let at = 0;
          for (const part of parts) {
            joined.set(part.subarray(0, Math.min(part.length, joined.length - at)), at);
            at += part.length;
            if (at >= joined.length) break;
          }
          return joined;
        };
        const start = await read(Math.min(file.length, 16));
        const mime = imageType(start);
        if (mime) {
          if (file.length > GRIDFS_PREVIEW_IMAGE_BYTES) return { kind: 'none', reason: 'tooLarge' };
          const whole = await read(file.length);
          return {
            kind: 'image',
            mime,
            dataUrl: `data:${mime};base64,${Buffer.from(whole).toString('base64')}`,
          };
        }
        const head = await read(Math.min(file.length, GRIDFS_PREVIEW_TEXT_BYTES));
        const cut = file.length > head.length;
        // A cut may fall inside a character: up to three bytes are left off to find its edge.
        for (let trim = 0; trim <= (cut ? 3 : 0); trim += 1) {
          try {
            const text = new TextDecoder('utf-8', { fatal: true }).decode(
              head.subarray(0, head.length - trim),
            );
            // Text that holds control characters other than whitespace is not shown as text.
            // eslint-disable-next-line no-control-regex
            if (/[\u0000-\u0008\u000e-\u001f]/.test(text)) break;
            return { kind: 'text', text, cut };
          } catch {
            // Try a shorter cut.
          }
        }
        return { kind: 'none', reason: 'binary' };
      },
    );
  }

  private findFile(request: {
    connectionId: string;
    database: string;
    bucket: string;
    fileId: string;
  }) {
    const id = fileIdOf(request.fileId);
    return this.options.operations.run(
      'gridfs_file',
      request.connectionId,
      async (client, signal) =>
        storedFile(
          await client
            .db(request.database)
            .collection(`${request.bucket}.files`)
            .findOne({ _id: { $eq: id } } as Document, { maxTimeMS: MAX_TIME_MS, signal }),
        ),
    );
  }

  private async started(): Promise<DataHostProcess> {
    const { fork, logger } = this.options;
    try {
      return await DataHostProcess.start({ fork, logger });
    } catch {
      throw new UserFacingError('UNAVAILABLE', 'The file could not be opened. Try again.');
    }
  }
}
