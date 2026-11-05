// SPDX-License-Identifier: GPL-3.0-or-later

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  ArchiveReader,
  ArchiveWriter,
  BsonDocumentSplitter,
  FileFormatError,
  decodeBsonDocument,
  detectDumpFile,
  dumpCollectionName,
  dumpMetadataText,
  parseDumpMetadata,
  readDumpFileName,
  toExtendedJsonText,
  type ArchiveEvent,
} from '@burrowly/core';
import { BSON } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { toDriverValue } from '../query/to-driver';

/*
 * Files written by the real mongodump, kept in fixtures/ and made by
 * scripts/make-dump-fixtures.mjs. Tests that run the tools themselves, in
 * both directions, are in dump-tools.integration.test.ts.
 */

const FIXTURES = join(__dirname, 'fixtures');
const fixture = (...path: string[]) => readFileSync(join(FIXTURES, ...path));

function readArchive(bytes: Uint8Array, chunk = bytes.length): ArchiveEvent[] {
  const reader = new ArchiveReader();
  const events: ArchiveEvent[] = [];
  for (let at = 0; at < bytes.length; at += chunk) {
    events.push(...reader.push(bytes.subarray(at, at + chunk)));
  }
  reader.finish();
  return events;
}

/** A dump directory as a Map of collection to its documents' bytes, as hex. */
function readDirectory(directory: string, unzip: boolean) {
  const collections = new Map<string, string[]>();
  for (const name of readdirSync(join(FIXTURES, directory, 'fixture'))) {
    const file = readDumpFileName(name);
    if (file?.kind !== 'data') continue;
    expect(file.gzip).toBe(unzip);
    const raw = fixture(directory, 'fixture', name);
    const splitter = new BsonDocumentSplitter();
    const pieces = splitter.push(unzip ? gunzipSync(raw) : raw);
    splitter.finish();
    collections.set(
      dumpCollectionName(file.stem) ?? '',
      pieces.map(({ bytes }) => Buffer.from(bytes).toString('hex')),
    );
  }
  return collections;
}

function archiveCollections(events: ArchiveEvent[]) {
  const collections = new Map<string, string[]>();
  for (const event of events) {
    if (event.kind !== 'document') continue;
    const hex = Buffer.from(event.bytes).toString('hex');
    collections.set(event.collection, [...(collections.get(event.collection) ?? []), hex]);
  }
  return collections;
}

/** Collections with documents: a directory also has a file for each empty one. */
const sorted = (collections: Map<string, string[]>) =>
  [...collections]
    .filter(([, documents]) => documents.length > 0)
    .map(([name, documents]) => [name, [...documents].sort()])
    .sort();

describe('files from the real mongodump', () => {
  const archive = fixture('fixture.archive');
  const events = readArchive(archive);

  it('knows the files for what they are', () => {
    expect(detectDumpFile(archive)).toBe('archive');
    expect(detectDumpFile(fixture('fixture.archive.gz'))).toBe('gzip');
  });

  it('reads the prelude and every collection of an archive', () => {
    expect(events[0]).toMatchObject({ kind: 'prelude', toolVersion: '100.14.1' });
    const named = events.flatMap((event) =>
      event.kind === 'collection' ? [[event.collection, event.type]] : [],
    );
    expect(named.sort()).toEqual([
      ['capped', 'collection'],
      ['empty', 'collection'],
      ['many', 'collection'],
      ['rules', 'collection'],
      ['series', 'timeseries'],
      ['sp ace/é', 'collection'],
      ['types', 'collection'],
      ['view', 'view'],
    ]);
  });

  it('checks every checksum the tools wrote, in any chunks', () => {
    const counts = (chunked: ArchiveEvent[]) =>
      chunked.flatMap((event) =>
        event.kind === 'end' ? [[event.collection, event.documents]] : [],
      );
    expect(new Map(counts(events) as [string, number][])).toEqual(
      new Map([
        ['capped', 0],
        ['empty', 0],
        ['many', 300],
        ['rules', 0],
        ['sp ace/é', 1],
        ['system.buckets.series', 1],
        ['types', 1],
        ['view', 0],
      ]),
    );
    for (const chunk of [1, 7, 4096]) {
      expect(counts(readArchive(archive, chunk))).toEqual(counts(events));
    }
  });

  it('refuses the tools’ file once a document byte changes', () => {
    const changed = Buffer.from(archive);
    const at = changed.indexOf('item 7');
    changed[at] = 0x4a;
    expect(() => readArchive(changed)).toThrow(FileFormatError);
  });

  it('reads gzip archives, as the same documents', () => {
    const unzipped = readArchive(gunzipSync(fixture('fixture.archive.gz')));
    expect(sorted(archiveCollections(unzipped))).toEqual(sorted(archiveCollections(events)));
  });

  it('finds the same bytes in the archive and in both directory forms', () => {
    const expected = sorted(archiveCollections(events));
    expect(sorted(readDirectory('dump', false))).toEqual(expected);
    expect(sorted(readDirectory('dump-gzip', true))).toEqual(expected);
  });

  it('reads every value exactly, down to the bytes', () => {
    const [types] = archiveCollections(events).get('types') ?? [];
    const bytes = Buffer.from(types ?? '', 'hex');
    const written = toDriverValue(decodeBsonDocument(bytes)) as BSON.Document;
    expect(Buffer.from(BSON.serialize(written)).toString('hex')).toBe(types);
  });

  it('reads metadata from the archive and from files alike', () => {
    for (const event of events) {
      if (event.kind !== 'collection') continue;
      const metadata = parseDumpMetadata(event.metadata);
      expect(metadata.collectionName).toBe(event.collection);
      expect(metadata.type).toBe(event.type);
    }
    const many = parseDumpMetadata(fixture('dump', 'fixture', 'many.metadata.json').toString());
    const names = many.indexes.map((index) => toExtendedJsonText(index, 'relaxed'));
    expect(names.join()).toContain('"name":"label_unique","unique":true');
    expect(names.join()).toContain('"expireAfterSeconds":60');
    const rules = parseDumpMetadata(fixture('dump', 'fixture', 'rules.metadata.json').toString());
    expect(toExtendedJsonText(rules.options, 'relaxed')).toContain(
      '"validator":{"a":{"$type":"int"}}',
    );
  });

  it('writes metadata back with every type as it was', () => {
    const text = fixture('dump', 'fixture', 'series.metadata.json').toString();
    const once = dumpMetadataText(parseDumpMetadata(text));
    expect(parseDumpMetadata(once)).toEqual(parseDumpMetadata(text));
    expect(once).toContain('"bucketMaxSpanSeconds":{"$numberInt":"3600"}');
  });

  it('writes a file the reader takes for the same collections', () => {
    const writer = new ArchiveWriter();
    const parts = [writer.start('8.0.0', 'burrowly-test')];
    const named = events.filter((event) => event.kind === 'collection');
    for (const { db, collection, metadata, type } of named) {
      parts.push(writer.collection(db, collection, metadata, type ?? 'collection'));
    }
    parts.push(writer.endCollections());
    for (const [collection, documents] of archiveCollections(events)) {
      parts.push(writer.begin('fixture', collection));
      for (const hex of documents) parts.push(writer.document(Buffer.from(hex, 'hex')));
      parts.push(writer.end());
    }
    for (const name of ['capped', 'empty', 'rules', 'view']) {
      parts.push(writer.begin('fixture', name), writer.end());
    }
    const again = readArchive(Buffer.concat(parts));
    expect(sorted(archiveCollections(again))).toEqual(sorted(archiveCollections(events)));
  });
});
