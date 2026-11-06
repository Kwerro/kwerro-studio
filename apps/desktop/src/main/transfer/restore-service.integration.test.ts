// SPDX-License-Identifier: GPL-3.0-or-later

import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ArchiveWriter, BsonDocumentSplitter, type BsonDocument } from '@burrowly/core';
import type {
  ConflictMode,
  DumpForm,
  JobInfo,
  JobReport,
  RestoreForm,
  RestorePreviewRequest,
} from '@burrowly/shared';
import { BSON, MongoClient, type Db, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { WriteService } from '../edit/write-service';
import { startMongod } from '../test-mongod';
import { dataTask, type DataTask } from '../../data-host/host';
import { dataTasks } from '../../data-host/tasks';
import { DumpService } from './dump-service';
import { JobRunner } from './job-runner';
import { RestoreService } from './restore-service';
import { forkTestDataHost } from './test-data-host';

/*
 * Whole restores against a real mongod: dumps made by mongodump (the
 * fixtures) and by Burrowly, and dumps made by hand to be hostile. The data
 * host's real tasks, the job runner and the write service all run.
 * `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000001';
const SOURCE = 'shop';
const TARGET = 'restored';
const FIXTURES = join(__dirname, 'fixtures');
const WRITE_COMMANDS = new Set([
  'insert',
  'update',
  'delete',
  'bulkWrite',
  'create',
  'createIndexes',
  'drop',
  'renameCollection',
]);

let server: MongoMemoryServer;
let client: MongoClient;
let dir: string;
let readOnly = false;
let sent: string[] = [];
let logger: ReturnType<typeof makeLogger>;
let finished: Map<string, () => void>;
let chosen: string | null;
let dumpTarget: string | null;
let jobs: JobRunner;
let writes: WriteService;
let restores: RestoreService;
let dumps: DumpService;
let hostTasks: Readonly<Record<string, DataTask>>;

const db = (name: string): Db => client.db(name);
const { EJSON } = BSON;
type AnyId = Document & { _id: unknown };
const infosOf = async (database: string) =>
  (await db(database).listCollections().toArray()) as Document[];

/** Waits for a job to end, and gives what it reported. */
async function ended(job: JobInfo): Promise<{ job: JobInfo; report: JobReport }> {
  await new Promise<void>((resolve) => {
    if (jobs.result(job.jobId).report) resolve();
    else finished.set(job.jobId, resolve);
  });
  const { job: info, report } = jobs.result(job.jobId);
  if (!report) throw new Error('no report');
  return { job: info, report };
}

async function choose(path: string, form: RestoreForm): Promise<string> {
  chosen = path;
  const { source } = await restores.choose({ form });
  if (!source) throw new Error('nothing chosen');
  return source.sourceId;
}

async function previewOf(
  path: string,
  form: RestoreForm,
  extra: Partial<RestorePreviewRequest> = {},
) {
  const sourceId = await choose(path, form);
  return restores.preview({
    sourceId,
    connectionId: CONNECTION_ID,
    sourceDatabase: null,
    database: TARGET,
    collection: null,
    mode: 'skip',
    replace: false,
    bypassValidation: false,
    ...extra,
  });
}

async function restored(
  path: string,
  form: RestoreForm,
  extra: Partial<RestorePreviewRequest> = {},
  removeLeftovers = false,
) {
  const preview = await previewOf(path, form, extra);
  const confirmation = preview.needsConfirmation ? preview.confirmationName : null;
  const { job } = await restores.run({
    previewId: preview.previewId,
    confirmation,
    removeLeftovers,
  });
  return { preview, ...(await ended(job)) };
}

const rawDocuments = (database: string, name: string) =>
  db(database)
    .collection(name)
    .find<Uint8Array>({}, { raw: true, sort: { _id: 1 } })
    .toArray()
    .then((documents) => documents.map((bytes) => Buffer.from(bytes).toString('hex')));

const names = async (database: string) =>
  (await db(database).listCollections({}, { nameOnly: true }).toArray())
    .map(({ name }) => String(name))
    .sort();

/** A dump file's documents, as hex, sorted: the same set as a collection's, whatever the order. */
function fileDocuments(bytes: Uint8Array): string[] {
  const splitter = new BsonDocumentSplitter();
  const pieces = splitter.push(bytes);
  splitter.finish();
  return pieces.map(({ bytes: piece }) => Buffer.from(piece).toString('hex')).sort();
}

interface Section {
  db?: string;
  collection: string;
  type?: string;
  options?: Document;
  indexes?: Document[];
  /** The collection the documents are under, when not the collection itself. */
  data?: string;
  documents?: Document[];
  /** Replaces the metadata text. */
  metadata?: string;
}

/** An archive made by hand, to say what a crafted dump could. */
function archive(sections: Section[], corrupt = false): Uint8Array {
  const writer = new ArchiveWriter();
  const parts: Uint8Array[] = [writer.start('8.2.6', 'test')];
  for (const section of sections) {
    const { db: database = SOURCE, collection, type = 'collection' } = section;
    const metadata =
      section.metadata ??
      EJSON.stringify(
        {
          options: section.options ?? {},
          indexes: section.indexes ?? [{ v: 2, key: { _id: 1 }, name: '_id_' }],
          collectionName: collection,
          type,
        },
        { relaxed: false },
      );
    parts.push(writer.collection(database, collection, metadata, type));
  }
  parts.push(writer.endCollections());
  for (const section of sections) {
    const { db: database = SOURCE, collection, type = 'collection' } = section;
    if (type === 'view') {
      parts.push(writer.begin(database, collection), writer.end());
      continue;
    }
    parts.push(writer.begin(database, section.data ?? collection));
    for (const document of section.documents ?? []) {
      const bytes = new Uint8Array(BSON.serialize(document));
      const written = writer.document(bytes);
      // Changes a byte after the checksum has counted it.
      if (corrupt) written[written.length - 2] = (written[written.length - 2] ?? 0) ^ 1;
      parts.push(written);
    }
    parts.push(writer.end());
  }
  return Buffer.concat(parts);
}

function file(bytes: Uint8Array, name = 'dump.archive'): string {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
}

const many = (count: number, start = 0) =>
  Array.from({ length: count }, (_, at) => ({
    _id: start + at,
    n: start + at,
    pad: 'x'.repeat(64),
  }));

beforeAll(async () => {
  server = await startMongod({ instance: { args: ['--setParameter', 'enableTestCommands=1'] } });
  client = new MongoClient(server.getUri(), { monitorCommands: true });
  client.on('commandStarted', ({ commandName }) => {
    if (WRITE_COMMANDS.has(commandName)) sent.push(commandName);
  });
  await client.connect();
  dir = mkdtempSync(join(tmpdir(), 'burrowly-restore-service-'));
}, 180_000);

afterAll(async () => {
  await client?.close();
  await server?.stop();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  readOnly = false;
  chosen = null;
  dumpTarget = null;
  finished = new Map();
  logger = makeLogger();
  for (const name of [SOURCE, TARGET, 'fixture', 'admin2']) await db(name).dropDatabase();
  const sessions = { client: () => client };
  const operations = new ReadOperations({ sessions, logger });
  writes = new WriteService({
    profiles: { profile: vi.fn(() => Promise.resolve({ readOnly })) } as never,
    operations,
    logger,
  });
  jobs = new JobRunner({
    logger,
    send: (job) => {
      if (job.finishedAt !== null) queueMicrotask(() => finished.get(job.jobId)?.());
    },
  });
  hostTasks = dataTasks;
  restores = new RestoreService({
    writes,
    jobs,
    fork: () => forkTestDataHost(hostTasks),
    logger,
    chooseSource: () => Promise.resolve(chosen),
  });
  dumps = new DumpService({
    operations,
    jobs,
    chooseTarget: () => Promise.resolve(dumpTarget),
    fork: forkTestDataHost,
    toolVersion: 'test',
    logger,
  });
  sent = [];
});

describe('choosing a dump', () => {
  it('gives the renderer an id and a name, never the folder', async () => {
    chosen = file(archive([{ collection: 'a' }]), 'shop.archive');
    const { source } = await restores.choose({ form: 'archive' });
    expect(source).toMatchObject({ name: 'shop.archive', form: 'archive', databases: [SOURCE] });
    expect(JSON.stringify(source)).not.toContain(dir);
  });

  it('refuses a folder chosen as an archive, and a file chosen as a folder', async () => {
    chosen = dir;
    await expect(restores.choose({ form: 'archive' })).rejects.toThrow('Choose a dump archive');
    chosen = file(archive([]));
    await expect(restores.choose({ form: 'directory' })).rejects.toThrow('Choose a dump folder');
  });
});

describe("restoring mongodump's own dumps", () => {
  const forms: [string, RestoreForm, string][] = [
    ['a folder', 'directory', join(FIXTURES, 'dump', 'fixture')],
    ['a gzip folder', 'directory', join(FIXTURES, 'dump-gzip', 'fixture')],
    ['an archive', 'archive', join(FIXTURES, 'fixture.archive')],
    ['a gzip archive', 'archive', join(FIXTURES, 'fixture.archive.gz')],
  ];

  it.each(forms)(
    'restores %s byte for byte, with views, time-series and indexes',
    async (_, form, path) => {
      const { report, job, preview } = await restored(path, form);
      expect(job.state).toBe('succeeded');
      expect(report).toMatchObject({ failed: 0, errorCode: null });
      expect(preview.collections.map(({ name, action }) => [name, action])).toEqual(
        expect.arrayContaining([
          ['many', 'create'],
          ['view', 'create'],
          ['series', 'create'],
        ]),
      );

      const plain = join(FIXTURES, 'dump', 'fixture');
      for (const name of ['many', 'types', 'capped', 'rules', 'sp ace/é', 'empty']) {
        const fileName = readdirSync(plain).find(
          (entry) =>
            entry.endsWith('.bson') &&
            decodeURIComponent(entry.replace(/\+/g, ' ').slice(0, -5)) === name,
        );
        if (!fileName) throw new Error(`no fixture for ${name}`);
        expect((await rawDocuments(TARGET, name)).sort()).toEqual(
          fileDocuments(readFileSync(join(plain, fileName))),
        );
      }
      const infos = await infosOf(TARGET);
      const info = (name: string) => infos.find((entry) => entry['name'] === name);
      expect(info('view')).toMatchObject({ type: 'view', options: { viewOn: 'many' } });
      expect(info('series')).toMatchObject({ type: 'timeseries' });
      expect(info('capped')?.['options']).toMatchObject({ capped: true });
      expect(info('rules')?.['options']).toMatchObject({ validator: { a: { $type: 'int' } } });
      expect(await db(TARGET).collection<AnyId>('series').countDocuments()).toBeGreaterThan(0);
      const seriesIndexes = await db(TARGET).collection<AnyId>('series').indexes();
      expect(seriesIndexes.map(({ name }) => name)).toContain('m_1_t_1');
      expect((await names(TARGET)).some((name) => name.startsWith('burrowly-restore-'))).toBe(
        false,
      );
    },
  );
});

describe('restoring what Burrowly dumped', () => {
  const forms: [DumpForm, boolean][] = [
    ['archive', true],
    ['archive', false],
    ['directory', true],
    ['directory', false],
  ];

  it.each(forms)('round-trips a %s dump (gzip %s)', async (form, gzip) => {
    const source = db(SOURCE);
    await source.collection<AnyId>('people').insertMany(many(2_500));
    await source
      .collection<AnyId>('people')
      .createIndex({ n: -1 }, { name: 'n_desc', unique: true });
    await source.createCollection('ttl');
    await source.collection<AnyId>('ttl').createIndex({ at: 1 }, { expireAfterSeconds: 3600 });
    dumpTarget = join(dir, `round-${form}-${String(gzip)}`);
    const dumped = await dumps.start({
      connectionId: CONNECTION_ID,
      database: SOURCE,
      collection: null,
      form,
      gzip,
    });
    if (!dumped.job) throw new Error('no dump');
    expect((await ended(dumped.job)).job.state).toBe('succeeded');

    const path = form === 'archive' ? dumpTarget : join(dumpTarget, SOURCE);
    const { report, preview } = await restored(path, form);
    expect(report).toMatchObject({ written: 2_500, failed: 0, errorCode: null });
    expect(preview.collections.find(({ name }) => name === 'ttl')?.notes).toContain('ttl');
    expect(await rawDocuments(TARGET, 'people')).toEqual(await rawDocuments(SOURCE, 'people'));
    const indexes = await db(TARGET).collection<AnyId>('people').indexes();
    expect(indexes.find(({ name }) => name === 'n_desc')).toMatchObject({ unique: true });
  });
});

describe('a read-only connection', () => {
  it('is refused at preview, with nothing sent', async () => {
    readOnly = true;
    await expect(
      previewOf(file(archive([{ collection: 'a', documents: many(3) }])), 'archive'),
    ).rejects.toThrow('read-only');
    expect(sent).toEqual([]);
  });

  it('stops a running restore at its next write, with nothing more sent', async () => {
    const preview = await previewOf(
      file(archive([{ collection: 'a', documents: many(10) }])),
      'archive',
    );
    readOnly = true;
    sent = [];
    const { job } = await restores.run({
      previewId: preview.previewId,
      confirmation: null,
      removeLeftovers: false,
    });
    const { report } = await ended(job);
    expect(report.errorCode).toBe('READ_ONLY');
    expect(sent).toEqual([]);
  });
});

describe('a hostile dump', () => {
  it('never writes system databases or collections, and lists them', async () => {
    const path = file(
      archive([
        {
          db: 'admin',
          collection: 'system.users',
          documents: [{ _id: 'evil.root', user: 'root' }],
        },
        { collection: 'system.js', documents: [{ _id: 'f', value: 'code' }] },
        { collection: 'system.buckets.loose', documents: [{ _id: 1 }] },
        { collection: 'system.views', documents: [{ _id: `${SOURCE}.v` }] },
        { collection: 'fine', documents: many(2) },
      ]),
    );
    const { report, preview } = await restored(path, 'archive');
    expect(preview.leftOut).toEqual(
      expect.arrayContaining([
        { name: 'admin.system.users', reason: 'systemDatabase' },
        { name: 'system.js', reason: 'systemCollection' },
        { name: 'system.buckets.loose', reason: 'systemCollection' },
        { name: 'system.views', reason: 'systemCollection' },
      ]),
    );
    expect(report).toMatchObject({ written: 2, errorCode: null });
    expect(await names(TARGET)).toEqual(['fine']);
    expect(
      await db('admin')
        .collection<AnyId>('system.users')
        .countDocuments({ _id: 'evil.root' } as Document),
    ).toBe(0);
  });

  it('refuses a system database as the target', async () => {
    await expect(
      previewOf(file(archive([{ collection: 'a' }])), 'archive', { database: 'admin' }),
    ).rejects.toThrow('system database');
  });

  it('leaves out options and index fields that are not on the list, and says so', async () => {
    const path = file(
      archive([
        {
          collection: 'odd',
          options: {
            storageEngine: { wiredTiger: { configString: 'x' } },
            validator: { a: { $type: 'int' } },
          },
          indexes: [
            { v: 2, key: { _id: 1 }, name: '_id_' },
            { v: 2, key: { a: 1 }, name: 'a_1', ns: `${SOURCE}.odd`, strange: true },
            { v: 2, name: 'no_key' },
          ],
          documents: [{ _id: 1, a: 1 }],
        },
      ]),
    );
    const { preview, report } = await restored(path, 'archive', { bypassValidation: true });
    expect(preview.collections[0]?.notes).toEqual(
      expect.arrayContaining(['optionsLeftOut', 'indexesLeftOut']),
    );
    expect(report.errorCode).toBeNull();
    const info = (await infosOf(TARGET)).find((entry) => entry['name'] === 'odd');
    expect(info?.['options']).not.toHaveProperty('storageEngine');
    const indexes = await db(TARGET).collection<AnyId>('odd').indexes();
    expect(indexes.map(({ name }) => name).sort()).toEqual(['_id_', 'a_1']);
    expect(indexes.find(({ name }) => name === 'a_1')).not.toHaveProperty('strange');
  });

  it('refuses a corrupt archive, and leaves what it would replace as it was', async () => {
    await db(TARGET)
      .collection<AnyId>('kept')
      .insertMany([{ _id: 'old' }]);
    const path = file(archive([{ collection: 'kept', documents: many(50) }], true));
    const { report } = await restored(path, 'archive', { replace: true });
    expect(report.errorCode).toBe('FILE_FAULT');
    expect(report.message).toContain('badChecksum');
    expect(await db(TARGET).collection<AnyId>('kept').find().toArray()).toEqual([{ _id: 'old' }]);
    expect(await names(TARGET)).toEqual(['kept']);
    expect(report.collections?.[0]).toMatchObject({ name: 'kept', state: 'notSwapped' });
  });

  it('does not follow a link in a dump folder', async () => {
    const folder = join(dir, 'linked', SOURCE);
    mkdirSync(folder, { recursive: true });
    const outside = join(dir, 'secret.bson');
    writeFileSync(outside, BSON.serialize({ _id: 'secret' }));
    symlinkSync(outside, join(folder, 'leak.bson'));
    writeFileSync(join(folder, 'fine.bson'), BSON.serialize({ _id: 1 }));
    const { preview } = await restored(folder, 'directory');
    expect(preview.collections.map(({ name }) => name)).toEqual(['fine']);
    expect(await names(TARGET)).toEqual(['fine']);
  });

  it('lists an oplog and leaves it out', async () => {
    const root = join(dir, 'with-oplog');
    mkdirSync(join(root, SOURCE), { recursive: true });
    writeFileSync(join(root, 'oplog.bson'), BSON.serialize({ op: 'i' }));
    writeFileSync(join(root, SOURCE, 'a.bson'), BSON.serialize({ _id: 1 }));
    const { preview, report } = await restored(root, 'directory');
    expect(preview.leftOut).toContainEqual({ name: 'oplog.bson', reason: 'oplog' });
    expect(report.written).toBe(1);
  });
});

describe('adding to collections that exist', () => {
  const dumpOf = (documents: Document[]) =>
    file(
      archive([{ collection: 'people', documents }]),
      `people-${String(documents.length)}.archive`,
    );

  it('skips documents whose _id is there, by default, and asks for no name', async () => {
    await db(TARGET).collection<AnyId>('people').insertMany(many(5));
    const { report, preview } = await restored(dumpOf(many(10)), 'archive');
    expect(preview.needsConfirmation).toBe(false);
    expect(preview.collections[0]).toMatchObject({ action: 'add', exists: true });
    expect(report).toMatchObject({ written: 5, skipped: 5, failed: 0 });
  });

  it('needs the database name typed to replace or merge stored documents', async () => {
    await db(TARGET).collection<AnyId>('people').insertOne({ _id: 0, n: 'old' });
    const preview = await previewOf(dumpOf(many(1)), 'archive', {
      mode: 'replace' as ConflictMode,
    });
    expect(preview).toMatchObject({ needsConfirmation: true, confirmationName: TARGET });
    await expect(
      restores.run({ previewId: preview.previewId, confirmation: 'wrong', removeLeftovers: false }),
    ).rejects.toThrow(`Type the name, ${TARGET}`);
    const { job } = await restores.run({
      previewId: preview.previewId,
      confirmation: TARGET,
      removeLeftovers: false,
    });
    expect((await ended(job)).report.written).toBe(1);
    expect(
      await db(TARGET)
        .collection<AnyId>('people')
        .findOne({ _id: 0 } as Document),
    ).toMatchObject({
      n: 0,
    });
  });

  it('leaves a view in place, and a collection of another kind', async () => {
    await db(TARGET).createCollection('people', { viewOn: 'other', pipeline: [] });
    const { preview, report } = await restored(dumpOf(many(3)), 'archive');
    expect(preview.collections[0]).toMatchObject({ action: 'keep', notes: ['typeClash'] });
    expect(report.collections?.[0]).toMatchObject({ state: 'kept', written: 0 });
  });
});

describe('replacing collections', () => {
  it('swaps a staged copy in, and leaves no staging behind', async () => {
    await db(TARGET)
      .collection<AnyId>('people')
      .insertMany([{ _id: 'old' }]);
    await db(TARGET).collection<AnyId>('other').insertOne({ _id: 'untouched' });
    const path = file(archive([{ collection: 'people', documents: many(20) }]));
    const { report, preview } = await restored(path, 'archive', { replace: true });
    expect(preview).toMatchObject({ needsConfirmation: true, confirmationName: TARGET });
    expect(report).toMatchObject({ written: 20, errorCode: null });
    expect(
      await db(TARGET)
        .collection<AnyId>('people')
        .countDocuments({ _id: 'old' } as Document),
    ).toBe(0);
    expect(await db(TARGET).collection<AnyId>('people').countDocuments()).toBe(20);
    expect(await names(TARGET)).toEqual(['other', 'people']);
  });

  it('does not swap a collection whose index cannot be built', async () => {
    await db(TARGET)
      .collection<AnyId>('people')
      .insertMany([{ _id: 'old' }]);
    const path = file(
      archive([
        {
          collection: 'people',
          indexes: [{ v: 2, key: { same: 1 }, name: 'same_1', unique: true }],
          documents: [
            { _id: 1, same: 1 },
            { _id: 2, same: 1 },
          ],
        },
      ]),
    );
    const { report } = await restored(path, 'archive', { replace: true });
    expect(report.errorCode).toBe('INDEX_FAILED');
    expect(report.collections?.[0]).toMatchObject({ state: 'notSwapped', indexesFailed: 1 });
    expect(await db(TARGET).collection<AnyId>('people').find().toArray()).toEqual([{ _id: 'old' }]);
    expect(await names(TARGET)).toEqual(['people']);
  });

  it('replaces a view with a collection, and a collection with a view', async () => {
    await db(TARGET).createCollection('base');
    await db(TARGET).createCollection('was_view', { viewOn: 'base', pipeline: [] });
    await db(TARGET).collection<AnyId>('was_collection').insertOne({ _id: 1 });
    const path = file(
      archive([
        { collection: 'was_view', documents: many(2) },
        {
          collection: 'was_collection',
          type: 'view',
          options: { viewOn: 'was_view', pipeline: [] },
        },
      ]),
    );
    const { report } = await restored(path, 'archive', { replace: true });
    expect(report.errorCode).toBeNull();
    const infos = await infosOf(TARGET);
    const type = (name: string): unknown => infos.find((entry) => entry['name'] === name)?.['type'];
    expect(type('was_view')).toBe('collection');
    expect(type('was_collection')).toBe('view');
  });

  it('stops when cancelled, and leaves the collections it would replace as they were', async () => {
    await db(TARGET)
      .collection<AnyId>('people')
      .insertMany([{ _id: 'old' }]);
    const path = file(archive([{ collection: 'people', documents: many(30_000) }]));
    const preview = await previewOf(path, 'archive', { replace: true });
    const { job } = await restores.run({
      previewId: preview.previewId,
      confirmation: TARGET,
      removeLeftovers: false,
    });
    await vi.waitFor(() => {
      expect(jobs.result(job.jobId).job.documents).toBeGreaterThan(0);
    }, 20_000);
    jobs.cancel(job.jobId);
    const { report } = await ended(job);
    expect(report.errorCode).toBe('CANCELLED');
    expect(await db(TARGET).collection<AnyId>('people').find().toArray()).toEqual([{ _id: 'old' }]);
    expect(await names(TARGET)).toEqual(['people']);
  });

  it('offers to remove staging an earlier restore left behind, and removes only those', async () => {
    await db(TARGET).collection<AnyId>('burrowly-restore-deadbeef-0').insertOne({ _id: 1 });
    await db(TARGET).collection<AnyId>('mine').insertOne({ _id: 1 });
    const path = file(archive([{ collection: 'people', documents: many(1) }]));
    const preview = await previewOf(path, 'archive');
    expect(preview.leftovers).toEqual(['burrowly-restore-deadbeef-0']);
    const { job } = await restores.run({
      previewId: preview.previewId,
      confirmation: null,
      removeLeftovers: true,
    });
    await ended(job);
    expect(await names(TARGET)).toEqual(['mine', 'people']);
  });
});

describe('a time-series collection', () => {
  it('is dropped and written again when replaced, as the preview warns', async () => {
    const path = join(FIXTURES, 'fixture.archive');
    await restored(path, 'archive', { collection: 'series' });
    const original = await db(TARGET).collection('series').countDocuments();
    await db(TARGET)
      .collection('series')
      .insertMany([
        { t: new Date(), m: 'extra' },
        { t: new Date(), m: 'extra' },
      ]);
    const { report, preview } = await restored(path, 'archive', {
      collection: 'series',
      replace: true,
    });
    expect(preview.collections[0]?.notes).toContain('dropsFirst');
    expect(report.errorCode).toBeNull();
    expect(await db(TARGET).collection('series').countDocuments()).toBe(original);
  });
});

describe('the write service', () => {
  const batch = { documents: 1, bytes: new Uint8Array(BSON.serialize({ _id: 1 })) };
  const target = (collection: string, buckets?: boolean) => ({
    jobId: '00000000-0000-4000-8000-0000000000aa',
    connectionId: CONNECTION_ID,
    database: TARGET,
    collection,
    mode: 'skip' as const,
    bypassValidation: false,
    ...(buckets !== undefined && { buckets }),
  });

  it('writes no batch to a system collection, and buckets only when a restore says so', async () => {
    for (const collection of ['system.js', 'system.views', 'system.buckets.s']) {
      await expect(writes.writeBatch(target(collection), batch)).rejects.toThrow(
        'System collections',
      );
    }
    await expect(writes.writeBatch(target('system.js', true), batch)).rejects.toThrow(
      'System collections',
    );
    expect(sent).toEqual([]);
  });

  it('takes no restore step on a system namespace, with nothing sent', async () => {
    const jobId = '00000000-0000-4000-8000-0000000000ab';
    const none: BsonDocument = { type: 'document', fields: [] };
    await expect(
      writes.restoreStep(jobId, CONNECTION_ID, 'admin', {
        kind: 'create',
        name: 'x',
        options: none,
      }),
    ).rejects.toThrow('system');
    await expect(
      writes.restoreStep(jobId, CONNECTION_ID, TARGET, { kind: 'drop', name: 'system.views' }),
    ).rejects.toThrow('system');
    await expect(
      writes.restoreStep(jobId, CONNECTION_ID, TARGET, {
        kind: 'rename',
        from: 'people',
        to: 'other',
        dropTarget: true,
      }),
    ).rejects.toThrow('system');
    expect(sent).toEqual([]);
  });

  it('takes no restore step on a read-only connection, with nothing sent', async () => {
    readOnly = true;
    await expect(
      writes.restoreStep('00000000-0000-4000-8000-0000000000ac', CONNECTION_ID, TARGET, {
        kind: 'drop',
        name: 'people',
      }),
    ).rejects.toThrow('read-only');
    expect(sent).toEqual([]);
  });
});

describe('a data host that lies', () => {
  const lying = (send: (context: Parameters<DataTask['run']>[1]) => Promise<unknown>) => {
    hostTasks = {
      ...dataTasks,
      restore: dataTask({ input: z.unknown(), run: (_, context) => send(context) }),
    };
  };
  const one = new Uint8Array(BSON.serialize({ _id: 'planted' }));

  it('is stopped when it names a section main never asked for, and nothing is swapped', async () => {
    await db(TARGET).collection<AnyId>('people').insertOne({ _id: 'old' });
    lying(async (context) => {
      await context.send({ documents: 1, bytes: one, first: 1, section: 7 });
      context.endBatches();
      return { documents: [1], bytes: 1 };
    });
    const path = file(archive([{ collection: 'people', documents: many(1) }]));
    const { report } = await restored(path, 'archive', { replace: true });
    expect(report.errorCode).toBe('INTERNAL');
    expect(await db(TARGET).collection<AnyId>('people').find().toArray()).toEqual([{ _id: 'old' }]);
    expect(await names(TARGET)).toEqual(['people']);
  });

  it('is not believed when it says it sent more than arrived, and nothing is swapped', async () => {
    await db(TARGET).collection<AnyId>('people').insertOne({ _id: 'old' });
    lying(async (context) => {
      await context.send({ documents: 1, bytes: one, first: 1, section: 0 });
      context.endBatches();
      return { documents: [2], bytes: 1 };
    });
    const path = file(archive([{ collection: 'people', documents: many(2) }]));
    const { report } = await restored(path, 'archive', { replace: true });
    expect(report).toMatchObject({ errorCode: 'INTERNAL' });
    expect(report.message).toContain('Not every document');
    expect(await db(TARGET).collection<AnyId>('people').find().toArray()).toEqual([{ _id: 'old' }]);
    expect(await names(TARGET)).toEqual(['people']);
  });
});

describe('choosing what to restore', () => {
  it('restores one collection of a dump', async () => {
    const path = file(
      archive([
        { collection: 'a', documents: many(2) },
        { collection: 'b', documents: many(3) },
      ]),
    );
    const { report } = await restored(path, 'archive', { collection: 'b' });
    expect(report.written).toBe(3);
    expect(await names(TARGET)).toEqual(['b']);
  });

  it('asks which database when a dump holds more than one, and never offers a system one', async () => {
    const path = file(
      archive([
        { collection: 'a', documents: many(1) },
        { db: 'admin', collection: 'c', documents: many(1) },
        { db: 'other', collection: 'b', documents: many(1) },
      ]),
    );
    chosen = path;
    const { source } = await restores.choose({ form: 'archive' });
    expect(source?.databases).toEqual([SOURCE, 'other']);
    await expect(previewOf(path, 'archive')).rejects.toThrow('more than one database');
    const { report } = await restored(path, 'archive', { sourceDatabase: 'other' });
    expect(report.written).toBe(1);
    expect(await names(TARGET)).toEqual(['b']);
  });
});

describe('logs', () => {
  it('hold no names from the dump and no paths', async () => {
    const path = file(
      archive([{ collection: 'secret-name', documents: [{ _id: 'secret-value' }] }]),
      'secret-file.archive',
    );
    await restored(path, 'archive');
    const logged = JSON.stringify(
      [logger.debug, logger.info, logger.warn, logger.error].map(
        (log) => vi.mocked(log).mock.calls,
      ),
    );
    expect(logged).not.toContain('secret');
    expect(logged).not.toContain(dir);
  });
});
