// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  ARCHIVE_MARK,
  ArchiveReader,
  MAX_ARCHIVE_COLLECTIONS,
  detectDumpFile,
  type ArchiveEvent,
} from './archive-reader';
import { ArchiveWriter } from './archive-writer';
import { Crc64 } from './crc64';
import { dumpMetadataText, dumpPreludeText, parseDumpMetadata } from './dump-metadata';
import { FileFormatError } from './file-error';

declare const TextEncoder: new () => { encode: (text: string) => Uint8Array };

const encode = (text: string) => new TextEncoder().encode(text);

function crcOf(...parts: Uint8Array[]): string {
  const crc = new Crc64();
  for (const part of parts) crc.update(part);
  return crc.value();
}

/** A real document: {"a": 1}. */
const documentBytes = (a: number) => new Uint8Array([12, 0, 0, 0, 0x10, 0x61, 0, a, 0, 0, 0, 0]);

const metadata = dumpMetadataText({ options: { type: 'document', fields: [] }, indexes: [] });

function join(parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

function archive(collections: Record<string, Uint8Array[]>): Uint8Array {
  const writer = new ArchiveWriter();
  const names = Object.keys(collections);
  const parts = [writer.start('8.0.0', 'burrowly-test')];
  for (const name of names) parts.push(writer.collection('db', name, metadata, 'collection'));
  parts.push(writer.endCollections());
  for (const name of names) {
    parts.push(writer.begin('db', name));
    for (const document of collections[name] ?? []) parts.push(writer.document(document));
    parts.push(writer.end());
  }
  return join(parts);
}

function read(bytes: Uint8Array, chunk = bytes.length || 1): ArchiveEvent[] {
  const reader = new ArchiveReader();
  const events: ArchiveEvent[] = [];
  for (let at = 0; at < bytes.length; at += chunk) {
    events.push(...reader.push(bytes.subarray(at, at + chunk)));
  }
  reader.finish();
  return events;
}

function failure(run: () => unknown): FileFormatError {
  try {
    run();
  } catch (error: unknown) {
    if (error instanceof FileFormatError) return error;
    throw error;
  }
  throw new Error('expected a FileFormatError');
}

const sample = () =>
  archive({ a: [documentBytes(1), documentBytes(2)], b: [], c: [documentBytes(3)] });

describe('Crc64', () => {
  it('gives the published check value', () => {
    // CRC-64/XZ of "123456789" is 0x995DC9BBDF1939FA.
    expect(BigInt.asUintN(64, BigInt(crcOf(encode('123456789'))))).toBe(0x995dc9bbdf1939fan);
    expect(crcOf()).toBe('0');
  });

  it('gives the same value however the bytes are cut', () => {
    const bytes = encode('the quick brown fox jumps over the lazy dog, twice over');
    const whole = crcOf(bytes);
    for (let cut = 0; cut <= bytes.length; cut++) {
      expect(crcOf(bytes.subarray(0, cut), bytes.subarray(cut))).toBe(whole);
    }
  });

  it('matches a byte at a time on every length around the wide path', () => {
    const bytes = Uint8Array.from({ length: 67 }, (_, at) => (at * 37 + 11) & 0xff);
    for (let length = 0; length <= bytes.length; length++) {
      const slow = new Crc64();
      for (const byte of bytes.subarray(0, length)) slow.update(new Uint8Array([byte]));
      expect(crcOf(bytes.subarray(0, length))).toBe(slow.value());
    }
  });
});

describe('ArchiveReader', () => {
  it('reads back what the writer wrote, in order', () => {
    expect(read(sample()).map(({ kind }) => kind)).toEqual([
      'prelude',
      'collection',
      'collection',
      'collection',
      'document',
      'document',
      'end',
      'end',
      'document',
      'end',
    ]);
  });

  it('gives each document its bytes, and each collection its count', () => {
    const events = read(sample());
    const documents = events.filter((event) => event.kind === 'document');
    expect(documents.map(({ collection, bytes }) => [collection, bytes])).toEqual([
      ['a', documentBytes(1)],
      ['a', documentBytes(2)],
      ['c', documentBytes(3)],
    ]);
    expect(events.filter((event) => event.kind === 'end').map((e) => e.documents)).toEqual([
      2, 0, 1,
    ]);
  });

  it('reads the prelude and the metadata', () => {
    const [prelude, collection] = read(sample());
    expect(prelude).toEqual({
      kind: 'prelude',
      serverVersion: '8.0.0',
      toolVersion: 'burrowly-test',
    });
    expect(collection).toEqual({
      kind: 'collection',
      db: 'db',
      collection: 'a',
      metadata,
      type: 'collection',
    });
  });

  it('gives the same events however the file is cut', () => {
    const bytes = sample();
    const whole = read(bytes).map((event) =>
      JSON.stringify(event, (_, value: unknown) =>
        value instanceof Uint8Array ? [...value] : value,
      ),
    );
    for (const chunk of [1, 2, 3, 5, 7, 64]) {
      const cut = read(bytes, chunk).map((event) =>
        JSON.stringify(event, (key, value: unknown) =>
          key === 'bytes' ? [...(value as Uint8Array)] : value,
        ),
      );
      expect(cut).toEqual(whole);
    }
  });

  it('follows collections that interleave', () => {
    const a = new ArchiveWriter();
    const b = new ArchiveWriter();
    const mark = new Uint8Array([0xff, 0xff, 0xff, 0xff]);
    const start = [
      a.start('8.0.0', 'test'),
      a.collection('db', 'a', metadata, 'collection'),
      a.collection('db', 'b', metadata, 'collection'),
      a.endCollections(),
    ];
    const headerA = a.begin('db', 'a');
    const headerB = b.begin('db', 'b');
    const bytes = join([
      ...start,
      headerA,
      a.document(documentBytes(1)),
      mark,
      headerB,
      b.document(documentBytes(2)),
      mark,
      headerA,
      a.document(documentBytes(3)),
      mark,
      // `end` closes the open section first, and these are closed already.
      b.end().subarray(mark.length),
      a.end().subarray(mark.length),
    ]);
    const ends = read(bytes).filter((event) => event.kind === 'end');
    expect(ends.map(({ collection, documents }) => [collection, documents])).toEqual([
      ['b', 1],
      ['a', 2],
    ]);
  });

  it('refuses a file cut at any byte', () => {
    const bytes = sample();
    for (let length = 0; length < bytes.length; length++) {
      const code = failure(() => read(bytes.subarray(0, length))).code;
      expect(['truncated']).toContain(code);
    }
  });

  it('refuses any changed document byte by its checksum', () => {
    const bytes = sample();
    const at = bytes.findIndex(
      (_, start) => bytes[start] === 12 && bytes[start + 4] === 0x10 && bytes[start + 7] === 1,
    );
    expect(at).toBeGreaterThan(0);
    const changed = bytes.slice();
    changed[at + 7] = 9;
    expect(failure(() => read(changed)).code).toBe('badChecksum');
  });

  it('never hands over a changed document as if nothing had happened', () => {
    const documents = (events: ArchiveEvent[]) =>
      events.flatMap((event) => (event.kind === 'document' ? [[...event.bytes]] : []));
    const bytes = sample();
    const clean = documents(read(bytes));
    for (let at = 0; at < bytes.length; at++) {
      const changed = bytes.slice();
      changed[at] = (changed[at] ?? 0) ^ 0x40;
      let events: ArchiveEvent[];
      try {
        events = read(changed);
      } catch (error: unknown) {
        expect(error).toBeInstanceOf(FileFormatError);
        continue;
      }
      // Only fields nothing reads can change and pass: a size, or a checksum not yet due.
      expect(documents(events)).toEqual(clean);
    }
  });

  it('refuses a file that is not an archive', () => {
    expect(failure(() => read(encode('hello there'))).code).toBe('notAnArchive');
    expect(failure(() => read(new Uint8Array([0x6d, 0xe2, 0x99, 0]))).code).toBe('notAnArchive');
  });

  it('refuses a version it does not know', () => {
    const bytes = sample();
    // `version` holds "0.1".
    const at = bytes.findIndex((_, start) => bytes[start] === 0x30 && bytes[start + 1] === 0x2e);
    const changed = bytes.slice();
    changed[at] = 0x31;
    expect(failure(() => read(changed)).code).toBe('unsupportedArchive');
  });

  it('refuses a document too large, before holding it', () => {
    const reader = new ArchiveReader(64);
    const head = join([new Uint8Array(ARCHIVE_MARK), new Uint8Array([0xff, 0xff, 0xff, 0x7f])]);
    expect(failure(() => reader.push(head)).code).toBe('bad-length');
  });

  it('refuses a collection that ends twice, or goes on after its end', () => {
    const writer = new ArchiveWriter();
    const start = [
      writer.start('8.0.0', 'test'),
      writer.collection('db', 'a', metadata, 'collection'),
      writer.endCollections(),
      writer.begin('db', 'a'),
      writer.end(),
    ];
    const again = join([...start, writer.begin('db', 'a'), writer.end()]);
    expect(failure(() => read(again)).code).toBe('badArchiveHeader');
  });

  it('refuses a collection named twice at the start', () => {
    const writer = new ArchiveWriter();
    const bytes = join([
      writer.start('8.0.0', 'test'),
      writer.collection('db', 'a', metadata, 'collection'),
      writer.collection('db', 'a', metadata, 'collection'),
    ]);
    expect(failure(() => read(bytes)).code).toBe('badArchiveHeader');
  });

  it('refuses a file missing a collection it named, even at a clean boundary', () => {
    const writer = new ArchiveWriter();
    const bytes = join([
      writer.start('8.0.0', 'test'),
      writer.collection('db', 'a', metadata, 'collection'),
      writer.collection('db', 'b', metadata, 'collection'),
      writer.endCollections(),
      writer.begin('db', 'a'),
      writer.end(),
    ]);
    expect(failure(() => read(bytes)).code).toBe('truncated');
  });

  it('refuses a file that stops at a clean boundary inside a collection it never named', () => {
    const writer = new ArchiveWriter();
    const bytes = join([
      writer.start('8.0.0', 'test'),
      writer.endCollections(),
      writer.begin('db', 'unnamed'),
      writer.document(documentBytes(1)),
      new Uint8Array([0xff, 0xff, 0xff, 0xff]),
    ]);
    expect(failure(() => read(bytes)).code).toBe('truncated');
  });

  it('refuses stray bytes after a complete file', () => {
    const bytes = join([sample(), new Uint8Array([1, 2])]);
    expect(failure(() => read(bytes)).code).toBe('truncated');
  });

  it('refuses a document straight after a collection ends', () => {
    const writer = new ArchiveWriter();
    const end = (() => {
      writer.start('8.0.0', 'test');
      writer.begin('db', 'a');
      return writer.end();
    })();
    const bytes = join([
      writer.start('8.0.0', 'test'),
      writer.collection('db', 'a', metadata, 'collection'),
      writer.endCollections(),
      writer.begin('db', 'a'),
      end.subarray(0, end.length - 4),
      documentBytes(1),
    ]);
    expect(failure(() => read(bytes)).code).toBe('badArchiveHeader');
  });

  it('expects the documents of a time-series collection under its buckets', () => {
    const writer = new ArchiveWriter();
    const bytes = join([
      writer.start('8.0.0', 'test'),
      writer.collection('db', 'ts', metadata, 'timeseries'),
      writer.endCollections(),
      writer.begin('db', 'system.buckets.ts'),
      writer.end(),
    ]);
    expect(read(bytes).at(-1)).toMatchObject({ kind: 'end', collection: 'system.buckets.ts' });
  });

  it('limits how many collections it follows', () => {
    expect(MAX_ARCHIVE_COLLECTIONS).toBe(100_000);
    const writer = new ArchiveWriter();
    const reader = new ArchiveReader();
    reader.push(join([writer.start('8.0.0', 'test'), writer.endCollections()]));
    const error = failure(() => {
      for (let n = 0; n <= MAX_ARCHIVE_COLLECTIONS; n++) {
        reader.push(writer.begin('db', `c${n}`));
        reader.push(new Uint8Array([0xff, 0xff, 0xff, 0xff]));
      }
    });
    expect(error.code).toBe('badArchiveHeader');
  });

  it('holds no names or contents in its errors', () => {
    const writer = new ArchiveWriter();
    const bytes = join([
      writer.start('8.0.0', 'test'),
      writer.collection('secret', 'secret', metadata, 'collection'),
    ]);
    const error = failure(() => read(bytes));
    expect(JSON.stringify(error) + error.message).not.toContain('secret');
  });
});

describe('detectDumpFile', () => {
  it('tells archives and gzip from the rest', () => {
    expect(detectDumpFile(new Uint8Array(ARCHIVE_MARK))).toBe('archive');
    expect(detectDumpFile(new Uint8Array([0x1f, 0x8b, 8, 0]))).toBe('gzip');
    expect(detectDumpFile(documentBytes(1))).toBe('unknown');
    expect(detectDumpFile(new Uint8Array())).toBe('unknown');
  });
});

describe('dump metadata', () => {
  const text = (json: string) => () => parseDumpMetadata(json);

  it('reads what it writes', () => {
    const written = dumpMetadataText({
      options: { type: 'document', fields: [['capped', { type: 'boolean', value: true }]] },
      indexes: [{ type: 'document', fields: [['name', { type: 'string', value: '_id_' }]] }],
      uuid: 'ab276d740864472ab2e9b4a7cadea645',
      collectionName: 'c',
      type: 'collection',
    });
    expect(parseDumpMetadata(written)).toMatchObject({
      uuid: 'ab276d740864472ab2e9b4a7cadea645',
      collectionName: 'c',
      type: 'collection',
      indexes: [{ type: 'document' }],
    });
  });

  it('allows options, indexes and the rest to be missing', () => {
    expect(parseDumpMetadata('{}')).toEqual({
      options: { type: 'document', fields: [] },
      indexes: [],
    });
  });

  it('refuses metadata of the wrong shape', () => {
    for (const json of [
      'not json',
      '{"options":1}',
      '{"indexes":{}}',
      '{"indexes":[1]}',
      '{"uuid":1}',
      '{"collectionName":{}}',
      '{"type":1}',
    ]) {
      expect(failure(text(json)).code).toBe('badMetadata');
    }
  });

  it('writes the prelude of a directory', () => {
    expect(dumpPreludeText('8.0.0', 'burrowly')).toBe(
      '{"ServerVersion":"8.0.0","ToolVersion":"burrowly"}',
    );
  });
});
