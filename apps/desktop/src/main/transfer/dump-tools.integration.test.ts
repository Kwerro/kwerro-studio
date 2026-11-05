// SPDX-License-Identifier: GPL-3.0-or-later

import { execFile, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  ArchiveReader,
  ArchiveWriter,
  BsonDocumentSplitter,
  dumpCollectionName,
  dumpFileNames,
  dumpMetadataText,
  dumpPreludeText,
  encodeDumpName,
  parseDumpMetadata,
  parseJsonFileDocument,
  readDumpFileName,
  type ArchiveEvent,
  type BsonDocument,
} from '@burrowly/core';
import { Binary, Decimal128, Double, Long, MongoClient, type Db, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMongod } from '../test-mongod';

/*
 * Burrowly's dump formats against MongoDB's own tools, in both directions.
 * The tools are only ever a test's counterpart: CI installs them, and they
 * are not shipped. On a machine without them these tests are skipped.
 */

const run = promisify(execFile);
const hasTools =
  spawnSync('mongodump', ['--version']).status === 0 &&
  spawnSync('mongorestore', ['--version']).status === 0;
if (process.env['CI'] && !hasTools) throw new Error('CI must install the MongoDB database tools.');

const SOURCE = 'source';
const MANY = 20_000;

const WEIRD_NAMES = ['sp ace', 'sl/ash', 'per%cent', 'é', 'con', 'nul', 'a:b*c', '日本語', 'x.y'];

type AnyId = Document & { _id: unknown };

function emptyDocument(): BsonDocument {
  return { type: 'document', fields: [] };
}

/** A document of metadata from what the server says of a collection, as a dump needs it. */
function metadataOf(indexes: Document[], options: Document, name: string, type: string): string {
  const text = (value: unknown) => JSON.stringify(value);
  const parse = (json: string): BsonDocument => {
    const parsed = parseJsonFileDocument(json);
    if (!parsed.ok) throw new Error(parsed.error.code);
    return parsed.value;
  };
  return dumpMetadataText({
    options: Object.keys(options).length > 0 ? parse(text(options)) : emptyDocument(),
    indexes: indexes.map((index) => parse(text(index))),
    collectionName: name,
    type,
  });
}

async function rawDocuments(db: Db, name: string): Promise<Uint8Array[]> {
  return db
    .collection(name)
    .find<Uint8Array>({}, { raw: true, sort: { _id: 1 } })
    .toArray();
}

const hex = (documents: readonly Uint8Array[]) =>
  documents.map((bytes) => Buffer.from(bytes).toString('hex'));

describe.skipIf(!hasTools)('dumps and MongoDB’s tools', () => {
  let mongod: MongoMemoryServer;
  let client: MongoClient;
  let source: Db;
  let uri: string;
  let directory: string;

  const tool = (name: string, ...args: string[]) =>
    run(name, ['--quiet', `--uri=${uri}`, ...args], { maxBuffer: 1 << 24 });

  const collectionNames = async (db: Db) =>
    (await db.listCollections({}, { nameOnly: true }).toArray())
      .map(({ name }) => name)
      .filter((name) => !name.startsWith('system.'))
      .sort();

  /** Writes a dump of `names`, as Burrowly will, and returns its parts. */
  async function writeArchive(names: string[]): Promise<Buffer> {
    const writer = new ArchiveWriter();
    const parts = [writer.start('8.2.6', 'burrowly-test')];
    for (const name of names) {
      const indexes = await source.collection(name).indexes();
      parts.push(
        writer.collection(SOURCE, name, metadataOf(indexes, {}, name, 'collection'), 'collection'),
      );
    }
    parts.push(writer.endCollections());
    for (const name of names) {
      parts.push(writer.begin(SOURCE, name));
      for (const bytes of await rawDocuments(source, name)) parts.push(writer.document(bytes));
      parts.push(writer.end());
    }
    return Buffer.concat(parts);
  }

  async function writeDirectory(root: string, names: string[], gzip: boolean): Promise<void> {
    const folder = join(root, encodeDumpName(SOURCE));
    await mkdir(folder, { recursive: true });
    const pack = (data: Uint8Array | string) => (gzip ? gzipSync(data) : data);
    await writeFile(join(root, 'prelude.json'), dumpPreludeText('8.2.6', 'burrowly-test'));
    for (const name of names) {
      const files = dumpFileNames(name, gzip);
      const indexes = await source.collection(name).indexes();
      await writeFile(
        join(folder, files.metadata),
        pack(metadataOf(indexes, {}, name, 'collection')),
      );
      await writeFile(
        join(folder, files.data),
        pack(Buffer.concat(await rawDocuments(source, name))),
      );
    }
  }

  const expectRestored = async (target: Db, names: string[]) => {
    expect(await collectionNames(target)).toEqual([...names].sort());
    for (const name of names) {
      expect(hex(await rawDocuments(target, name))).toEqual(hex(await rawDocuments(source, name)));
      const indexNames = (await target.collection(name).indexes()).map((index) => index.name);
      const sourceNames = (await source.collection(name).indexes()).map((index) => index.name);
      expect(indexNames.sort()).toEqual(sourceNames.sort());
    }
  };

  function readArchive(bytes: Uint8Array, chunk = 65_536): ArchiveEvent[] {
    const reader = new ArchiveReader();
    const events: ArchiveEvent[] = [];
    for (let at = 0; at < bytes.length; at += chunk) {
      events.push(...reader.push(bytes.subarray(at, at + chunk)));
    }
    reader.finish();
    return events;
  }

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'burrowly-dump-'));
    mongod = await startMongod();
    uri = mongod.getUri();
    client = await MongoClient.connect(uri);
    source = client.db(SOURCE);

    await source.collection<AnyId>('types').insertOne({
      _id: 1,
      long: Long.fromString('9007199254740993'),
      double: new Double(1),
      decimal: Decimal128.fromString('1.10'),
      binary: new Binary(Buffer.from('hi'), 5),
      nested: { z: 1, 2: 2, b: ['é😀'] },
    });
    const many = source.collection<AnyId>('many');
    await many.insertMany(
      Array.from({ length: MANY }, (_, n) => ({
        _id: n,
        label: `item ${n}`,
        pad: 'x'.repeat(500),
      })),
    );
    await many.createIndex({ label: 1 }, { unique: true, name: 'label_unique' });
    await source
      .collection<AnyId>('other')
      .insertMany(Array.from({ length: MANY }, (_, n) => ({ _id: n, pad: 'y'.repeat(500) })));
    await source.createCollection('empty');
    for (const name of WEIRD_NAMES) await source.collection<AnyId>(name).insertOne({ _id: name });
  });

  afterAll(async () => {
    await client?.close();
    await mongod?.stop();
    await rm(directory, { recursive: true, force: true });
  });

  const ALL = ['types', 'many', 'other', 'empty', ...WEIRD_NAMES];
  const restoreInto = (target: string) => [`--nsFrom=${SOURCE}.*`, `--nsTo=${target}.*`];

  describe('mongorestore reads what Burrowly writes', () => {
    it('as an archive', async () => {
      const file = join(directory, 'own.archive');
      await writeFile(file, await writeArchive(ALL));
      await tool('mongorestore', `--archive=${file}`, ...restoreInto('fromArchive'));
      await expectRestored(client.db('fromArchive'), ALL);
    });

    it('as a gzip archive', async () => {
      const file = join(directory, 'own.archive.gz');
      await writeFile(file, gzipSync(await writeArchive(ALL)));
      await tool('mongorestore', '--gzip', `--archive=${file}`, ...restoreInto('fromGzip'));
      await expectRestored(client.db('fromGzip'), ALL);
    });

    it('as a directory, Windows device names and all', async () => {
      const root = join(directory, 'own-dir');
      await writeDirectory(root, ALL, false);
      await tool('mongorestore', `--dir=${root}`, ...restoreInto('fromDir'));
      await expectRestored(client.db('fromDir'), ALL);
    });

    it('as a gzip directory', async () => {
      const root = join(directory, 'own-dir-gz');
      await writeDirectory(root, ALL, true);
      await tool('mongorestore', '--gzip', `--dir=${root}`, ...restoreInto('fromDirGz'));
      await expectRestored(client.db('fromDirGz'), ALL);
    });

    it('and refuses it once a byte changes, as Burrowly does', async () => {
      const bytes = await writeArchive(['types']);
      // Still a valid document, so only the checksum can tell: é becomes è.
      const bad = Buffer.from(bytes);
      bad[bytes.indexOf(Buffer.from('é😀')) + 1] = 0xa8;
      expect(() => readArchive(bad)).toThrow('badChecksum');
      const file = join(directory, 'bad.archive');
      await writeFile(file, bad);
      await expect(
        tool('mongorestore', `--archive=${file}`, ...restoreInto('fromBad')),
      ).rejects.toThrow();
    });
  });

  describe('Burrowly reads what mongodump writes', () => {
    const archiveDocuments = (events: ArchiveEvent[]) => {
      const collections = new Map<string, Uint8Array[]>();
      for (const event of events) {
        if (event.kind !== 'document') continue;
        const list = collections.get(event.collection) ?? [];
        list.push(event.bytes.slice());
        collections.set(event.collection, list);
      }
      return collections;
    };

    const expectSameAsServer = async (collections: Map<string, Uint8Array[]>) => {
      for (const name of ALL) {
        const found = hex(collections.get(name) ?? []).sort();
        expect(found).toEqual(hex(await rawDocuments(source, name)).sort());
      }
    };

    it('as an archive', async () => {
      const file = join(directory, 'tool.archive');
      await tool('mongodump', `--db=${SOURCE}`, `--archive=${file}`);
      await expectSameAsServer(archiveDocuments(readArchive(await readFile(file))));
    });

    it('with collections interleaved, every checksum still holding', async () => {
      const db = client.db('mixed');
      const pad = 'x'.repeat(3000);
      for (const name of ['one', 'two']) {
        await db
          .collection<AnyId>(name)
          .insertMany(Array.from({ length: MANY }, (_, n) => ({ _id: n, pad })));
      }
      const file = join(directory, 'mixed.archive');
      await tool('mongodump', '--db=mixed', `--archive=${file}`);
      const events = readArchive(await readFile(file));
      const order = events.flatMap((event) =>
        event.kind === 'document' ? [event.collection] : [],
      );
      expect(order.filter((name, at) => at > 0 && name !== order[at - 1]).length).toBeGreaterThan(
        1,
      );
      const counts = events.flatMap((event) => (event.kind === 'end' ? [event.documents] : []));
      expect(counts).toEqual([MANY, MANY]);
      await rm(file);
    });

    it('as a gzip archive', async () => {
      const file = join(directory, 'tool.archive.gz');
      await tool('mongodump', `--db=${SOURCE}`, '--gzip', `--archive=${file}`);
      await expectSameAsServer(archiveDocuments(readArchive(gunzipSync(await readFile(file)))));
    });

    async function readDumpDirectory(root: string) {
      const folder = join(root, SOURCE);
      const collections = new Map<string, Uint8Array[]>();
      for (const name of await readdir(folder)) {
        const file = readDumpFileName(name);
        if (file?.kind !== 'data') continue;
        const raw = await readFile(join(folder, name));
        const metaName = dumpFileNamesFor(file.stem, file.gzip);
        const meta = await readFile(join(folder, metaName));
        const metadata = parseDumpMetadata((file.gzip ? gunzipSync(meta) : meta).toString());
        const splitter = new BsonDocumentSplitter();
        const pieces = splitter.push(file.gzip ? gunzipSync(raw) : raw);
        splitter.finish();
        collections.set(
          dumpCollectionName(file.stem, metadata.collectionName) ?? '',
          pieces.map(({ bytes }) => bytes),
        );
      }
      return collections;
    }

    const dumpFileNamesFor = (stem: string, gzip: boolean) =>
      `${stem}.metadata.json${gzip ? '.gz' : ''}`;

    it('as a directory', async () => {
      const root = join(directory, 'tool-dir');
      await tool('mongodump', `--db=${SOURCE}`, `--out=${root}`);
      await expectSameAsServer(await readDumpDirectory(root));
    });

    it('as a gzip directory', async () => {
      const root = join(directory, 'tool-dir-gz');
      await tool('mongodump', `--db=${SOURCE}`, '--gzip', `--out=${root}`);
      await expectSameAsServer(await readDumpDirectory(root));
    });

    it('finds the real name of a collection whose file name was cut', async () => {
      const db = client.db('long');
      const name = `é${'x'.repeat(90)}${'é'.repeat(60)}`;
      await db.collection<AnyId>(name).insertOne({ _id: 1 });
      const root = join(directory, 'tool-long');
      await tool('mongodump', '--db=long', `--out=${root}`);
      const files = await readdir(join(root, 'long'));
      const data = files.flatMap((file) => {
        const read = readDumpFileName(file);
        return read?.kind === 'data' ? [read] : [];
      });
      expect(data).toHaveLength(1);
      const stem = data[0]?.stem ?? '';
      expect(stem).not.toBe(encodeDumpName(name));
      const metadata = parseDumpMetadata(
        (await readFile(join(root, 'long', `${stem}.metadata.json`))).toString(),
      );
      expect(dumpCollectionName(stem, metadata.collectionName)).toBe(name);
    });
  });
});
