// SPDX-License-Identifier: GPL-3.0-or-later

import { decodeUtf8 } from '../bson/utf8';
import type { BsonDocument } from '../ejson/value';
import type { QueryErrorCode } from '../query/errors';
import { FileFormatError } from './file-error';
import { parseJsonFileDocument } from './json-document';

/** The most bytes one JSON document may take: text runs well over the 16 MiB of its BSON. */
export const MAX_JSON_DOCUMENT_BYTES = 48 * 1024 * 1024;

const BYTE_ORDER_MARK = [0xef, 0xbb, 0xbf];
const QUOTE = 0x22;
const COMMA = 0x2c;
const OPEN_ARRAY = 0x5b;
const BACKSLASH = 0x5c;
const CLOSE_ARRAY = 0x5d;
const OPEN_OBJECT = 0x7b;
const CLOSE_OBJECT = 0x7d;
const LINE_FEED = 0x0a;
const FIRST_PRINTABLE = 0x20;

const isSpace = (byte: number) =>
  byte === 0x20 || byte === LINE_FEED || byte === 0x0d || byte === 0x09;

/** One document's bytes, not yet read, and where it starts in the file. */
export interface JsonPiece {
  bytes: Uint8Array;
  document: number;
  line: number;
  column: number;
}

/** Between documents: what the file's shape allows next. */
type Place = 'start' | 'stream' | 'arrayStart' | 'arrayNext' | 'arrayItem' | 'closed';

function joined(parts: Uint8Array[], length: number): Uint8Array {
  const [only] = parts;
  if (only && parts.length === 1) return only;
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

/**
 * Finds the documents in a JSON file as its chunks arrive, holding only the
 * document being read: one array of documents, or documents one after
 * another with any spacing (as newline-delimited JSON). Reads the structure
 * only; `readJsonPiece` reads each document.
 *
 * A fault here means the document boundaries are lost, so `push` and
 * `finish` throw `FileFormatError` and the file cannot go on. Documents that
 * came before it in the same chunk are returned first. Pieces may share the
 * memory of the chunk they came from.
 */
export class JsonDocumentSplitter {
  private place: Place = 'start';
  private markBytes = 0;
  private depth = 0;
  private inString = false;
  private escaped = false;
  private held: Uint8Array[] = [];
  private heldBytes = 0;
  private line = 1;
  /** Bytes of the file seen, and where the current line began. */
  private seen = 0;
  private lineStart = 0;
  private count = 0;
  private startLine = 1;
  private startColumn = 1;
  private fault: FileFormatError | undefined;

  constructor(private readonly maxBytes = MAX_JSON_DOCUMENT_BYTES) {}

  push(chunk: Uint8Array): JsonPiece[] {
    if (this.fault) throw this.fault;
    const pieces: JsonPiece[] = [];
    try {
      this.read(chunk, pieces);
    } catch (error: unknown) {
      // The documents before a fault are good: they go out now, and the fault with the next call.
      if (pieces.length === 0 || !(error instanceof FileFormatError)) throw error;
      this.fault = error;
    }
    return pieces;
  }

  private read(chunk: Uint8Array, pieces: JsonPiece[]): void {
    let from = 0;
    for (let at = 0; at < chunk.length; at++) {
      const byte = chunk[at] ?? 0;
      if (this.depth > 0) {
        if (this.inside(byte)) {
          const bytes = chunk.subarray(from, at + 1);
          pieces.push(this.finishPiece(bytes));
        }
      } else if (byte === OPEN_OBJECT && this.acceptsDocument()) {
        this.count += 1;
        this.startLine = this.line;
        this.startColumn = this.seen + at - this.lineStart + 1;
        this.depth = 1;
        from = at;
      } else {
        this.between(byte, this.seen + at);
      }
      if (byte === LINE_FEED) {
        this.line += 1;
        this.lineStart = this.seen + at + 1;
      }
    }
    if (this.depth > 0) {
      const rest = chunk.subarray(from);
      this.heldBytes += rest.length;
      if (this.heldBytes > this.maxBytes) this.fail('tooLong');
      this.held.push(rest);
    }
    this.seen += chunk.length;
  }

  /** The file has ended: it must not stop inside a document or an array. */
  finish(): void {
    if (this.fault) throw this.fault;
    if (this.depth > 0) this.fail('unexpectedEnd', true);
    if (this.place.startsWith('array')) this.fail('unexpectedEnd');
  }

  private fail(code: QueryErrorCode, atStart = code === 'tooLong'): never {
    throw new FileFormatError(code, {
      document: this.count,
      line: atStart ? this.startLine : this.line,
      ...(atStart && { column: this.startColumn }),
    });
  }

  private failAt(code: QueryErrorCode, offset: number): never {
    throw new FileFormatError(code, {
      document: this.count + 1,
      line: this.line,
      column: offset - this.lineStart + 1,
    });
  }

  /** One byte of a document. True when it was the document's last. */
  private inside(byte: number): boolean {
    if (this.inString) {
      if (this.escaped) this.escaped = false;
      else if (byte === BACKSLASH) this.escaped = true;
      else if (byte === QUOTE) this.inString = false;
      // A raw line break cannot be in a JSON string: the closing quote is missing.
      else if (byte < FIRST_PRINTABLE) this.fail('unterminatedString', true);
      return false;
    }
    if (byte === QUOTE) this.inString = true;
    else if (byte === OPEN_OBJECT || byte === OPEN_ARRAY) this.depth += 1;
    else if (byte === CLOSE_OBJECT || byte === CLOSE_ARRAY) this.depth -= 1;
    return this.depth === 0;
  }

  private finishPiece(tail: Uint8Array): JsonPiece {
    const length = this.heldBytes + tail.length;
    if (length > this.maxBytes) this.fail('tooLong');
    const bytes = joined([...this.held, tail], length);
    this.held = [];
    this.heldBytes = 0;
    if (this.place === 'start') this.place = 'stream';
    else if (this.place !== 'stream') this.place = 'arrayNext';
    return { bytes, document: this.count, line: this.startLine, column: this.startColumn };
  }

  private acceptsDocument(): boolean {
    return (
      this.markBytes % BYTE_ORDER_MARK.length === 0 &&
      (this.place === 'start' ||
        this.place === 'stream' ||
        this.place === 'arrayStart' ||
        this.place === 'arrayItem')
    );
  }

  /** One byte outside any document. */
  private between(byte: number, offset: number): void {
    if (offset === this.markBytes && byte === BYTE_ORDER_MARK[this.markBytes]) {
      this.markBytes += 1;
      return;
    }
    if (this.markBytes % BYTE_ORDER_MARK.length !== 0) this.failAt('unexpectedToken', offset);
    if (isSpace(byte)) return;
    switch (this.place) {
      case 'start':
        if (byte !== OPEN_ARRAY) this.failAt('notADocument', offset);
        this.place = 'arrayStart';
        return;
      case 'arrayStart':
        if (byte === CLOSE_ARRAY) this.place = 'closed';
        else this.failAt('notADocument', offset);
        return;
      case 'arrayNext':
        if (byte === COMMA) this.place = 'arrayItem';
        else if (byte === CLOSE_ARRAY) this.place = 'closed';
        else this.failAt('unexpectedToken', offset);
        return;
      case 'arrayItem':
      case 'stream':
        this.failAt('notADocument', offset);
        return;
      case 'closed':
        this.failAt('trailingInput', offset);
    }
  }
}

/** Where an offset in a document's text falls, from where the document starts. */
function positionIn(text: string, offset: number, piece: JsonPiece) {
  let line = piece.line;
  let lineStart = -1;
  for (let at = text.indexOf('\n'); at !== -1 && at < offset; at = text.indexOf('\n', at + 1)) {
    line += 1;
    lineStart = at;
  }
  const column = lineStart < 0 ? piece.column + offset : offset - lineStart;
  return { document: piece.document, line, column };
}

/**
 * Reads one document found by the splitter. A fault here is in this document
 * alone: it throws `FileFormatError`, and the file can go on with the next.
 */
export function readJsonPiece(piece: JsonPiece): BsonDocument {
  let text: string;
  try {
    text = decodeUtf8(piece.bytes);
  } catch {
    const { document, line, column } = piece;
    throw new FileFormatError('invalidUtf8', { document, line, column });
  }
  const parsed = parseJsonFileDocument(text);
  if (parsed.ok) return parsed.value;
  throw new FileFormatError(parsed.error.code, positionIn(text, parsed.error.offset, piece));
}
