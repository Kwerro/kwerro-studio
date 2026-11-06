// SPDX-License-Identifier: GPL-3.0-or-later

import { BsonDecodeError, decodeBsonDocument } from '../bson/decode';
import { fieldOf, type BsonDocument } from '../ejson/value';
import { BsonDocumentSplitter, MAX_BSON_DOCUMENT_BYTES, type BsonPiece } from './bson-splitter';
import { Crc64 } from './crc64';
import { FileFormatError, type FileErrorCode } from './file-error';

/*
 * The mongodump archive format, as seen from what the tools write. After a
 * mark and a prelude come one document per collection, a terminator, then
 * sections: a header naming a collection, its documents and a terminator.
 * Collections may interleave. Each one's last section is an empty one whose
 * header says EOF and carries the checksum of all its documents.
 */

export const ARCHIVE_MARK = [0x6d, 0xe2, 0x99, 0x81] as const;

/** The most collections one archive may name, so that a crafted file stays bounded. */
export const MAX_ARCHIVE_COLLECTIONS = 100_000;

const BUCKETS_PREFIX = 'system.buckets.';

export type ArchiveEvent =
  | { kind: 'prelude'; serverVersion?: string; toolVersion?: string }
  /** The metadata is untrusted text: `parseDumpMetadata` reads it. */
  | { kind: 'collection'; db: string; collection: string; metadata: string; type?: string }
  /** The bytes may share the memory of their chunk. */
  | { kind: 'document'; db: string; collection: string; bytes: Uint8Array; offset: number }
  | { kind: 'end'; db: string; collection: string; documents: number };

interface Section {
  key: string;
  db: string;
  collection: string;
  crc: Crc64;
  documents: number;
  ended: boolean;
}

type Place = 'mark' | 'prelude' | 'collections' | 'header' | 'documents' | 'endMark';

const text = (document: BsonDocument, name: string): string | undefined => {
  const value = fieldOf(document, name);
  return value?.type === 'string' ? value.value : undefined;
};

const namespace = (db: string, collection: string) => JSON.stringify([db, collection]);

/**
 * Reads an archive's chunks into events, holding only the document being
 * read and one checksum per collection. Any fault means the rest cannot be
 * trusted: `push` and `finish` throw `FileFormatError`, and what was already
 * read stays read. A file that stops early, at any point, is refused.
 */
export class ArchiveReader {
  private readonly splitter: BsonDocumentSplitter;
  private readonly sections = new Map<string, Section>();
  /** Collections named at the start: each must end before the file does. */
  private readonly expected = new Set<string>();
  private place: Place = 'mark';
  private markBytes = 0;
  private current: Section | undefined;

  /**
   * `listOnly` reads the collections an archive names and nothing past them,
   * so that a fault further on is found by the reading that needs it.
   */
  constructor(
    maxBytes = MAX_BSON_DOCUMENT_BYTES,
    private readonly listOnly = false,
  ) {
    this.splitter = new BsonDocumentSplitter(maxBytes, true);
  }

  /** Every collection the archive holds has been named: what follows is documents. */
  get listed(): boolean {
    return this.place !== 'mark' && this.place !== 'prelude' && this.place !== 'collections';
  }

  push(chunk: Uint8Array): ArchiveEvent[] {
    const body = this.place === 'mark' ? this.afterMark(chunk) : chunk;
    const events: ArchiveEvent[] = [];
    if (this.listOnly && this.listed) return events;
    for (const piece of this.splitter.push(body)) {
      if (this.listOnly && this.listed) break;
      this.read(piece, events);
    }
    return events;
  }

  /** The file has ended: it must have ended every collection it began. */
  finish(): void {
    this.splitter.finish();
    if (this.place !== 'header') this.fail('truncated');
    for (const section of this.sections.values()) {
      if (!section.ended) this.fail('truncated');
    }
    if (this.expected.size > 0) this.fail('truncated');
  }

  private fail(code: FileErrorCode, piece?: BsonPiece): never {
    throw new FileFormatError(code, {
      document: this.current?.documents ?? 0,
      ...(piece && { offset: piece.offset + ARCHIVE_MARK.length }),
    });
  }

  private afterMark(chunk: Uint8Array): Uint8Array {
    let at = 0;
    while (at < chunk.length && this.markBytes < ARCHIVE_MARK.length) {
      if (chunk[at] !== ARCHIVE_MARK[this.markBytes]) this.fail('notAnArchive');
      this.markBytes += 1;
      at += 1;
    }
    if (this.markBytes === ARCHIVE_MARK.length) this.place = 'prelude';
    return chunk.subarray(at);
  }

  private decode(piece: BsonPiece): BsonDocument {
    try {
      return decodeBsonDocument(piece.bytes);
    } catch (error: unknown) {
      if (error instanceof BsonDecodeError) this.fail(error.code, piece);
      throw error;
    }
  }

  private read(piece: BsonPiece, events: ArchiveEvent[]): void {
    switch (this.place) {
      case 'mark':
      case 'prelude':
        this.prelude(piece, events);
        break;
      case 'collections':
        this.collection(piece, events);
        break;
      case 'header':
        this.header(piece, events);
        break;
      case 'documents':
        this.document(piece, events);
        break;
      case 'endMark':
        if (!piece.terminator) this.fail('badArchiveHeader', piece);
        this.current = undefined;
        this.place = 'header';
    }
  }

  private prelude(piece: BsonPiece, events: ArchiveEvent[]): void {
    if (piece.terminator) this.fail('badArchiveHeader', piece);
    const document = this.decode(piece);
    const version = text(document, 'version');
    if (version === undefined) this.fail('badArchiveHeader', piece);
    if (!version.startsWith('0.')) this.fail('unsupportedArchive', piece);
    const serverVersion = text(document, 'server_version');
    const toolVersion = text(document, 'tool_version');
    events.push({
      kind: 'prelude',
      ...(serverVersion !== undefined && { serverVersion }),
      ...(toolVersion !== undefined && { toolVersion }),
    });
    this.place = 'collections';
  }

  private collection(piece: BsonPiece, events: ArchiveEvent[]): void {
    if (piece.terminator) {
      this.place = 'header';
      return;
    }
    const document = this.decode(piece);
    const db = text(document, 'db');
    const collection = text(document, 'collection');
    const metadata = text(document, 'metadata');
    if (db === undefined || collection === undefined || metadata === undefined) {
      this.fail('badArchiveHeader', piece);
    }
    const type = text(document, 'type');
    // A time-series collection's documents are under its buckets collection.
    const stored = type === 'timeseries' ? `${BUCKETS_PREFIX}${collection}` : collection;
    const key = namespace(db, stored);
    if (this.expected.has(key) || this.expected.size >= MAX_ARCHIVE_COLLECTIONS) {
      this.fail('badArchiveHeader', piece);
    }
    this.expected.add(key);
    events.push({
      kind: 'collection',
      db,
      collection,
      metadata,
      ...(type !== undefined && { type }),
    });
  }

  private header(piece: BsonPiece, events: ArchiveEvent[]): void {
    if (piece.terminator) this.fail('badArchiveHeader', piece);
    const document = this.decode(piece);
    const db = text(document, 'db');
    const collection = text(document, 'collection');
    const ended = fieldOf(document, 'EOF');
    if (db === undefined || collection === undefined || ended?.type !== 'boolean') {
      this.fail('badArchiveHeader', piece);
    }
    const section = this.section(db, collection, piece);
    if (section.ended) this.fail('badArchiveHeader', piece);
    this.current = section;
    if (!ended.value) {
      this.place = 'documents';
      return;
    }

    const crc = fieldOf(document, 'CRC');
    if (crc?.type !== 'int64' && crc?.type !== 'int32') this.fail('badArchiveHeader', piece);
    if (crc.value !== section.crc.value()) this.fail('badChecksum', piece);
    section.ended = true;
    this.expected.delete(section.key);
    events.push({ kind: 'end', db, collection, documents: section.documents });
    this.place = 'endMark';
  }

  private section(db: string, collection: string, piece: BsonPiece): Section {
    const key = namespace(db, collection);
    const known = this.sections.get(key);
    if (known) return known;
    if (this.sections.size >= MAX_ARCHIVE_COLLECTIONS) this.fail('badArchiveHeader', piece);
    const section = { key, db, collection, crc: new Crc64(), documents: 0, ended: false };
    this.sections.set(key, section);
    return section;
  }

  private document(piece: BsonPiece, events: ArchiveEvent[]): void {
    if (piece.terminator) {
      this.current = undefined;
      this.place = 'header';
      return;
    }
    const section = this.current;
    if (!section) this.fail('badArchiveHeader', piece);
    section.crc.update(piece.bytes);
    section.documents += 1;
    const { db, collection } = section;
    events.push({
      kind: 'document',
      db,
      collection,
      bytes: piece.bytes,
      offset: piece.offset + ARCHIVE_MARK.length,
    });
  }
}

export type DumpFileKind = 'archive' | 'gzip' | 'unknown';

/** What a file's first four bytes say it is. A gzip file may hold an archive or BSON. */
export function detectDumpFile(bytes: Uint8Array): DumpFileKind {
  if (ARCHIVE_MARK.every((byte, at) => bytes[at] === byte)) return 'archive';
  return bytes[0] === 0x1f && bytes[1] === 0x8b ? 'gzip' : 'unknown';
}
