// SPDX-License-Identifier: GPL-3.0-or-later

import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import {
  BatchPacker,
  decodeGridfsPiece,
  encodeGridfsPiece,
  GridfsPieceError,
} from '@burrowly/core';
import {
  DOCUMENT_FAULT,
  FILE_FAULT,
  GridfsDownloadTaskInputSchema,
  GridfsUploadTaskInputSchema,
  type DataBatch,
  type GridfsDownloadTaskSummary,
  type GridfsUploadTaskSummary,
} from '@burrowly/shared';
import { FileOutput, writing } from './file-output';
import { dataTask, TaskFailure } from './host';

/*
 * The file side of GridFS. Main holds the driver and checks the chunks
 * against the file's document; these tasks only move bytes, as pieces of
 * `{ n, data }` (see gridfs-pieces.ts in core), in order, and say how many
 * they moved. Anything out of order or larger than said ends the task.
 */

/** Not followed where the system can refuse it; Windows has no such flag. */
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const SMALLEST_DOCUMENT = 5;

function* documentsIn({ bytes }: DataBatch): Generator<Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  while (at < bytes.length) {
    const length = at + 4 <= bytes.length ? view.getInt32(at, true) : 0;
    if (length < SMALLEST_DOCUMENT) throw new TaskFailure(`${DOCUMENT_FAULT}bad-length`);
    yield bytes.subarray(at, at + length);
    at += length;
  }
}

function piece(bytes: Uint8Array) {
  try {
    return decodeGridfsPiece(bytes);
  } catch (error: unknown) {
    if (error instanceof GridfsPieceError) throw new TaskFailure('gridfs-piece');
    throw error;
  }
}

/** Only the system's code for a file error: its message holds the path. */
function fileFault(error: unknown): unknown {
  if (error instanceof TaskFailure) return error;
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === 'string' && /^E[A-Z]+$/.test(code)
    ? new TaskFailure(`${FILE_FAULT}${code}`)
    : error;
}

/** Writes the pieces main sends, in order, into the file it names. */
export const gridfsDownloadTask = dataTask({
  input: GridfsDownloadTaskInputSchema,
  async run({ path, length }, context): Promise<GridfsDownloadTaskSummary> {
    const out = new FileOutput(path);
    let bytes = 0;
    let pieces = 0;
    try {
      await writing(async () => {
        for await (const batch of context.batches()) {
          for (const document of documentsIn(batch)) {
            const { n, data } = piece(document);
            if (n !== pieces) throw new TaskFailure('gridfs-order');
            if (bytes + data.length > length) throw new TaskFailure('gridfs-length');
            await out.write(data);
            bytes += data.length;
            pieces += 1;
          }
          context.progress({ documents: pieces, bytes, totalBytes: length });
        }
        await out.close();
      });
    } catch (error: unknown) {
      await out.destroy();
      throw error;
    }
    return { bytes, pieces };
  },
});

/** Reads the file main names, in pieces of the chunk size, and sends them in order. */
export const gridfsUploadTask = dataTask({
  input: GridfsUploadTaskInputSchema,
  async run({ path, chunkSize, size }, context): Promise<GridfsUploadTaskSummary> {
    const found = await lstat(path).catch((error: unknown) => {
      throw fileFault(error);
    });
    if (!found.isFile()) throw new TaskFailure('notAFile');
    if (found.size !== size) throw new TaskFailure('gridfs-changed');
    const handle = await open(path, constants.O_RDONLY | NO_FOLLOW).catch((error: unknown) => {
      throw fileFault(error);
    });
    let bytes = 0;
    let pieces = 0;
    // Each piece is a chunk; batches hold as many as fit the protocol's limits.
    const packer = new BatchPacker();
    try {
      const buffer = new Uint8Array(chunkSize);
      for (;;) {
        if (context.signal.aborted) throw new TaskFailure('cancelled');
        // A chunk is filled whole, so only the last one is short.
        let filled = 0;
        while (filled < chunkSize) {
          const { bytesRead } = await handle.read(buffer, filled, chunkSize - filled, null);
          if (bytesRead === 0) break;
          filled += bytesRead;
        }
        if (filled === 0) break;
        for (const batch of packer.add(encodeGridfsPiece(pieces, buffer.slice(0, filled)))) {
          await context.send(batch);
        }
        bytes += filled;
        pieces += 1;
        if (bytes > size) throw new TaskFailure('gridfs-changed');
        context.progress({ documents: pieces, bytes, totalBytes: size });
        if (filled < chunkSize) break;
      }
      const last = packer.flush();
      if (last) await context.send(last);
      context.endBatches();
    } catch (error: unknown) {
      throw fileFault(error);
    } finally {
      await handle.close().catch(() => undefined);
    }
    if (bytes !== size) throw new TaskFailure('gridfs-changed');
    return { bytes, pieces };
  },
});
