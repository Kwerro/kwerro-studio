// SPDX-License-Identifier: GPL-3.0-or-later

import { once } from 'node:events';
import { createReadStream, createWriteStream, type WriteStream } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import type { FindCursor } from 'mongodb';
import { BsonDecodeError, decodeBsonDocument, toExtendedJsonText } from '@burrowly/core';
import {
  MAX_CSV_COLUMNS,
  type ExportProgress,
  type ExportRequest,
  type ExportResponse,
} from '@burrowly/shared';
import { queryRejection } from '../browse/browse-errors';
import { PRESERVE_TYPES } from '../browse/browse-service';
import { pageSort } from '../browse/paging';
import type { ReadOperations } from '../browse/read-operations';
import { UserFacingError } from '../ipc/user-facing-error';
import type { Logger } from '../logger';
import { csvField, flattenDocument, protectFormula } from './export-format';
import { findRead, findStatement } from '../script/find-statement';
import { queryDocument } from './query-documents';

/** An export may read for this long on the server before it gives up. */
const DEFAULT_MAX_TIME_MS = 10 * 60_000;
/** Exports running at once; more are refused until one finishes. */
const MAX_RUNNING = 2;
const BATCH_SIZE = 1_000;
const PROGRESS_INTERVAL_MS = 250;

export interface ExporterOptions {
  operations: Pick<ReadOperations, 'run' | 'cancel'>;
  logger: Logger;
  onProgress: (progress: ExportProgress) => void;
  maxTimeMs?: number;
  now?: () => number;
}

/** An error writing the file, without the path (which may name the user). */
class FileWriteError extends Error {
  constructor(readonly code: string) {
    super('file write failed');
  }
}

/** A file written in order, waiting whenever the disk falls behind, so memory stays small. */
class FileOutput {
  private readonly stream: WriteStream;
  private failure: Error | undefined;

  constructor(path: string) {
    // Exported documents may hold personal data: readable by the user only.
    this.stream = createWriteStream(path, { mode: 0o600 });
    this.stream.on('error', (error: Error) => {
      this.failure = error;
    });
  }

  async write(text: string): Promise<void> {
    if (this.failure) throw this.failure;
    if (!this.stream.write(text)) await once(this.stream, 'drain');
  }

  async close(): Promise<void> {
    if (this.failure) throw this.failure;
    this.stream.end();
    await once(this.stream, 'finish');
  }

  /**
   * Stops writing and waits until the file is closed. The file opens
   * asynchronously: without waiting, an export cancelled at once could
   * create its file after the caller removed it.
   */
  async destroy(): Promise<void> {
    if (this.stream.closed) return;
    const closed = once(this.stream, 'close').catch(() => undefined);
    this.stream.destroy();
    await closed;
  }
}

/** Wraps file-system errors so only their code is reported. */
async function writing<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (typeof code === 'string' && /^E[A-Z]+$/.test(code)) throw new FileWriteError(code);
    throw error;
  }
}

/**
 * Writes what a query selects to a file: JSON (an array, one document per
 * line, as relaxed, extended or canonical Extended JSON) or CSV. Documents
 * are read as raw BSON and decoded here, so fields keep their order and
 * every value its type. They are streamed, never all held in memory. The
 * file is written next to the target as `.partial` and renamed when
 * complete, so a cancelled or failed export leaves nothing behind. Reads
 * only; never logs documents or paths.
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
    this.running++;
    const partial = `${path}.partial`;
    const rows = `${path}.rows.partial`;
    const { logger } = this.options;
    try {
      const documents = await this.options.operations.run(
        'export',
        request.connectionId,
        async (client, signal) => {
          const { query } = request;
          const maxTimeMs = this.options.maxTimeMs ?? DEFAULT_MAX_TIME_MS;
          // A Script-mode find with cursor options carries its statement; main reads it again.
          const scripted = query.script
            ? findRead(findStatement(query.script), maxTimeMs)
            : undefined;
          const projection = scripted
            ? scripted.projection
            : queryDocument(query.projection, 'projection');
          const skip = scripted?.skip ?? query.skip;
          const limit = scripted?.limit ?? query.limit;
          const cursor = client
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
          try {
            return request.format === 'json'
              ? await this.writeJson(cursor, request, partial)
              : await this.writeCsv(cursor, request, partial, rows, signal);
          } catch (error: unknown) {
            if (error instanceof FileWriteError) {
              throw new UserFacingError(
                'INTERNAL',
                `The file could not be written (${error.code}).`,
              );
            }
            if (error instanceof BsonDecodeError) {
              throw new UserFacingError(
                'INTERNAL',
                `A document could not be read (${error.code}).`,
              );
            }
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
      await rm(partial, { force: true });
      throw error;
    } finally {
      await rm(rows, { force: true });
      this.running--;
    }
  }

  cancel(exportId: string) {
    return this.options.operations.cancel(exportId);
  }

  private progress(exportId: string): (documents: number) => void {
    const now = this.options.now ?? Date.now;
    let last = now();
    return (documents) => {
      if (now() - last < PROGRESS_INTERVAL_MS) return;
      last = now();
      this.options.onProgress({ exportId, documents });
    };
  }

  private async writeJson(
    cursor: FindCursor<Uint8Array>,
    { exportId, jsonMode }: ExportRequest,
    path: string,
  ): Promise<number> {
    const out = new FileOutput(path);
    const report = this.progress(exportId);
    let count = 0;
    try {
      await writing(() => out.write('['));
      for await (const bytes of cursor) {
        const text = toExtendedJsonText(decodeBsonDocument(bytes), jsonMode);
        await writing(() => out.write(`${count === 0 ? '\n' : ',\n'}${text}`));
        report(++count);
      }
      await writing(() => out.write(count === 0 ? ']\n' : '\n]\n'));
      await writing(() => out.close());
      return count;
    } catch (error: unknown) {
      await out.destroy();
      throw error;
    }
  }

  /**
   * CSV needs every column before the first row, and a document anywhere
   * may add one. So the rows go to a temporary file first, as cells by
   * column number, while the columns are collected; then the CSV is written
   * from it. Memory holds the column names only.
   */
  private async writeCsv(
    cursor: FindCursor<Uint8Array>,
    { exportId, formulaProtection }: ExportRequest,
    path: string,
    rowsPath: string,
    signal: AbortSignal,
  ): Promise<number> {
    const report = this.progress(exportId);
    const columns = new Map<string, number>();
    let count = 0;

    const rows = new FileOutput(rowsPath);
    try {
      for await (const bytes of cursor) {
        const row: [number, string][] = [];
        const document = decodeBsonDocument(bytes);
        for (const [field, cell] of flattenDocument(document, formulaProtection)) {
          let column = columns.get(field);
          if (column === undefined) {
            if (columns.size >= MAX_CSV_COLUMNS) {
              throw new UserFacingError(
                'INVALID_REQUEST',
                `These documents have more than ${MAX_CSV_COLUMNS.toLocaleString('en')} different fields, too many for CSV. Export as JSON, or project fewer fields.`,
              );
            }
            column = columns.size;
            columns.set(field, column);
          }
          row.push([column, cell]);
        }
        await writing(() => rows.write(`${JSON.stringify(row)}\n`));
        report(++count);
      }
      await writing(() => rows.close());
    } catch (error: unknown) {
      await rows.destroy();
      throw error;
    }

    const out = new FileOutput(path);
    try {
      const header = [...columns.keys()].map((name) =>
        csvField(formulaProtection ? protectFormula(name) : name),
      );
      // No documents, no columns: an empty file rather than a blank line.
      if (header.length > 0) await writing(() => out.write(`${header.join(',')}\r\n`));
      const lines = createInterface({ input: createReadStream(rowsPath), crlfDelay: Infinity });
      for await (const line of lines) {
        signal.throwIfAborted();
        const cells = new Array<string>(columns.size).fill('');
        for (const [column, cell] of JSON.parse(line) as [number, string][]) {
          cells[column] = csvField(cell);
        }
        await writing(() => out.write(`${cells.join(',')}\r\n`));
      }
      await writing(() => out.close());
      return count;
    } catch (error: unknown) {
      await out.destroy();
      throw error;
    }
  }
}
