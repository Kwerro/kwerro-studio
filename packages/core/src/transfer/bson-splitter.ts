// SPDX-License-Identifier: GPL-3.0-or-later

import { FileFormatError } from './file-error';

/** The server's limit for a stored document, with the room it keeps for its own use. */
export const MAX_BSON_DOCUMENT_BYTES = 16 * 1024 * 1024 + 16 * 1024;

const LENGTH_BYTES = 4;
const SMALLEST_DOCUMENT = 5;

/** One document's bytes, as stored, and where it starts in the file. */
export interface BsonPiece {
  bytes: Uint8Array;
  document: number;
  offset: number;
  /** An archive's section mark, in place of a document: `bytes` is empty. */
  terminator?: true;
}

/** The length field of an archive's section mark, 0xffffffff. */
const TERMINATOR = -1;
const NO_BYTES = new Uint8Array(0);

/**
 * Finds the documents in a BSON file as its chunks arrive, holding only the
 * document being read. Reads each document's length and nothing else, so
 * what is inside is still unchecked. A length outside the limits means the
 * rest of the file cannot be found: `push` and `finish` then throw
 * `FileFormatError`, after returning the documents before it in the same
 * chunk. Pieces may share the memory of their chunk.
 */
export class BsonDocumentSplitter {
  private readonly header = new Uint8Array(LENGTH_BYTES);
  private headerBytes = 0;
  private current: Uint8Array | undefined;
  private filled = 0;
  private seen = 0;
  private count = 0;
  private start = 0;
  private fault: FileFormatError | undefined;

  constructor(
    private readonly maxBytes = MAX_BSON_DOCUMENT_BYTES,
    private readonly terminators = false,
  ) {}

  push(chunk: Uint8Array): BsonPiece[] {
    if (this.fault) throw this.fault;
    const pieces: BsonPiece[] = [];
    try {
      this.read(chunk, pieces);
    } catch (error: unknown) {
      // The documents before a fault are good: they go out now, and the fault with the next call.
      if (pieces.length === 0 || !(error instanceof FileFormatError)) throw error;
      this.fault = error;
    }
    return pieces;
  }

  private read(chunk: Uint8Array, pieces: BsonPiece[]): void {
    let at = 0;
    while (at < chunk.length) {
      if (this.current) {
        const take = Math.min(this.current.length - this.filled, chunk.length - at);
        this.current.set(chunk.subarray(at, at + take), this.filled);
        this.filled += take;
        at += take;
        if (this.filled === this.current.length) {
          pieces.push(this.piece(this.current));
          this.current = undefined;
        }
        continue;
      }
      if (this.headerBytes === 0) {
        this.count += 1;
        this.start = this.seen + at;
      }
      const take = Math.min(LENGTH_BYTES - this.headerBytes, chunk.length - at);
      this.header.set(chunk.subarray(at, at + take), this.headerBytes);
      this.headerBytes += take;
      at += take;
      if (this.headerBytes < LENGTH_BYTES) break;

      this.headerBytes = 0;
      const length = new DataView(this.header.buffer).getInt32(0, true);
      if (length === TERMINATOR && this.terminators) {
        pieces.push({ ...this.piece(NO_BYTES), terminator: true });
        continue;
      }
      if (length < SMALLEST_DOCUMENT || length > this.maxBytes) this.fail('bad-length');
      const body = length - LENGTH_BYTES;
      // A whole document in this chunk needs no copy.
      if (take === LENGTH_BYTES && body <= chunk.length - at) {
        pieces.push(this.piece(chunk.subarray(at - LENGTH_BYTES, at + body)));
        at += body;
        continue;
      }
      this.current = new Uint8Array(length);
      this.current.set(this.header);
      this.filled = LENGTH_BYTES;
    }
    this.seen += chunk.length;
  }

  /** The file has ended: it must not stop inside a document. */
  finish(): void {
    if (this.fault) throw this.fault;
    if (this.headerBytes > 0 || this.current) this.fail('truncated');
  }

  private piece(bytes: Uint8Array): BsonPiece {
    return { bytes, document: this.count, offset: this.start };
  }

  private fail(code: 'bad-length' | 'truncated'): never {
    throw new FileFormatError(code, { document: this.count, offset: this.start });
  }
}
