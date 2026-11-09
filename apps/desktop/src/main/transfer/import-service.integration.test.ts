// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConflictMode, ImportRead, JobInfo, JobReport } from '@burrowly/shared';
import { Long, MongoClient, type Db, type Decimal128, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { WriteService } from '../edit/write-service';
import { startMongod } from '../test-mongod';
import { ImportService } from './import-service';
import { JobRunner } from './job-runner';
import { forkTestDataHost } from './test-data-host';

/*
 * Whole imports against a real mongod: a real file, a data host's real
 * tasks, the job runner and the write service. `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000001';
const DATABASE = 'imports';
const WRITE_COMMANDS = new Set(['insert', 'update', 'delete', 'bulkWrite']);

let server: MongoMemoryServer;
let client: MongoClient;
let db: Db;
let dir: string;
let readOnly = false;
let sent: string[] = [];
let forks = 0;
let logger: ReturnType<typeof makeLogger>;
let finished: Map<string, () => void>;
let chosen: string | null;
let imports: ImportService;
let jobs: JobRunner;
let writes: WriteService;

const fork = () => {
  forks += 1;
  return forkTestDataHost();
};

function file(contents: string | Uint8Array, name = 'data.json'): string {
  const path = join(dir, name);
  writeFileSync(path, contents);
  return path;
}

const reading = (format: ImportRead['format'], extra: Partial<ImportRead> = {}): ImportRead => ({
  format,
  delimiter: ',',
  header: true,
  ownExport: false,
  columns: [],
  fields: [],
  ...extra,
});

async function choose(path: string): Promise<string> {
  chosen = path;
  const { source } = await imports.chooseFile();
  if (!source) throw new Error('nothing chosen');
  return source.sourceId;
}

const target = (collection: string) => ({
  connectionId: CONNECTION_ID,
  database: DATABASE,
  collection,
});

async function previewOf(
  path: string,
  collection: string,
  mode: ConflictMode = 'skip',
  read = reading('json'),
) {
  const sourceId = await choose(path);
  return imports.preview({
    ...target(collection),
    sourceId,
    read,
    mode,
    bypassValidation: false,
  });
}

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

async function imported(
  path: string,
  collection: string,
  mode: ConflictMode = 'skip',
  read = reading('json'),
) {
  const { previewId } = await previewOf(path, collection, mode, read);
  const confirmation = mode === 'replace' || mode === 'merge' ? collection : null;
  const { job } = await imports.run({ previewId, confirmation, check: false });
  return ended(job);
}

const stored = (collection: string) =>
  db.collection<Document>(collection).find({}).sort({ _id: 1 }).toArray();

beforeAll(async () => {
  server = await startMongod({ instance: { args: ['--setParameter', 'enableTestCommands=1'] } });
  client = new MongoClient(server.getUri(), { monitorCommands: true });
  client.on('commandStarted', ({ commandName }) => {
    if (WRITE_COMMANDS.has(commandName)) sent.push(commandName);
  });
  await client.connect();
  dir = mkdtempSync(join(tmpdir(), 'burrowly-import-service-'));
}, 180_000);

afterAll(async () => {
  await client?.close();
  await server?.stop();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  readOnly = false;
  forks = 0;
  chosen = null;
  finished = new Map();
  logger = makeLogger();
  db = client.db(DATABASE);
  await db.dropDatabase();
  const sessions = { client: () => client };
  writes = new WriteService({
    profiles: { profile: vi.fn(() => Promise.resolve({ readOnly })) } as never,
    operations: new ReadOperations({ sessions, logger }),
    logger,
  });
  jobs = new JobRunner({
    logger,
    send: (job) => {
      if (job.finishedAt !== null) queueMicrotask(() => finished.get(job.jobId)?.());
    },
  });
  imports = new ImportService({
    writes,
    jobs,
    fork,
    logger,
    chooseFile: () => Promise.resolve(chosen),
  });
  sent = [];
});

describe('choosing a file', () => {
  it('gives the renderer an id and a name, never the folder', async () => {
    chosen = file('{}', 'people.json');
    const { source } = await imports.chooseFile();
    expect(source).toMatchObject({ name: 'people.json', size: 2 });
    expect(JSON.stringify(source)).not.toContain(dir);
  });

  it('gives nothing when the dialog is closed', async () => {
    chosen = null;
    expect(await imports.chooseFile()).toEqual({ source: null });
  });

  it('refuses what is not a regular file', async () => {
    chosen = dir;
    await expect(imports.chooseFile()).rejects.toThrow('Only a regular file');
  });

  it('forgets the oldest of many files', async () => {
    const first = await choose(file('{}'));
    for (let count = 0; count < 8; count += 1) await choose(file('{}'));
    await expect(
      imports.inspect({
        sourceId: first,
        format: null,
        delimiter: null,
        header: true,
        ownExport: false,
      }),
    ).rejects.toThrow('Choose the file again');
  });
});

describe('inspecting a file', () => {
  const inspect = (sourceId: string, format: ImportRead['format'] | null = null) =>
    imports.inspect({ sourceId, format, delimiter: null, header: true, ownExport: false });

  it('lists a JSON file’s fields, nested ones by path', async () => {
    const sourceId = await choose(file('{"_id":1,"a":{"b":1,"c":{}}}\n{"d":[1]}\n'));
    expect(await inspect(sourceId)).toMatchObject({
      format: 'json',
      csv: null,
      fields: ['_id', 'a.b', 'a.c', 'd'],
    });
  });

  it('goes by the file’s extension before its contents', async () => {
    const sourceId = await choose(file('{"a":1},2\n', 'odd.csv'));
    expect(await inspect(sourceId)).toMatchObject({ format: 'csv' });
  });

  it('says the same for a file it can only partly read', async () => {
    const sourceId = await choose(file('{"a":1}\nnot json'));
    expect(await inspect(sourceId)).toMatchObject({
      fields: ['a'],
      fatal: { code: 'notADocument', document: 2 },
    });
  });

  it('turns a compressed file away in words', async () => {
    const sourceId = await choose(file(Buffer.from([0x1f, 0x8b, 8, 0])));
    await expect(inspect(sourceId)).rejects.toThrow('This file is compressed');
  });

  it('never touches the server', async () => {
    await inspect(await choose(file('{"a":1}')));
    expect(sent).toEqual([]);
  });
});

describe('a preview', () => {
  it('shows the first documents as they would be written, and writes nothing', async () => {
    const lines = Array.from({ length: 30 }, (_, id) => `{"_id":${id + 1}}`);
    const preview = await previewOf(file(lines.join('\n')), 'people');
    expect(preview.documents).toHaveLength(20);
    expect(preview.documents[0]).toEqual({ document: 1, text: '{"_id":1}', truncated: false });
    expect(preview.target).toEqual({ exists: false, type: 'collection', documents: 0 });
    expect(preview.needsConfirmation).toBe(false);
    expect(sent).toEqual([]);
    expect(await db.listCollections().toArray()).toEqual([]);
  });

  it('gives each document its place in the file, past a bad one', async () => {
    const preview = await previewOf(file('{"a":1}\n{"a":01}\n{"a":3}\n'), 'people');
    expect(preview.documents.map(({ document }) => document)).toEqual([1, 3]);
    expect(preview.faults).toEqual([expect.objectContaining({ document: 2 })]);
  });

  it('cuts a large document short, and says so', async () => {
    const preview = await previewOf(file(`{"a":"${'x'.repeat(100_000)}"}`), 'people');
    expect(preview.documents[0]?.truncated).toBe(true);
    expect(preview.documents[0]?.text).toHaveLength(64 * 1024);
  });

  it('says what the target holds', async () => {
    await db.collection('people').insertMany([{ _id: 1 as never }, { _id: 2 as never }]);
    const preview = await previewOf(file('{"a":1}'), 'people', 'replace');
    expect(preview.target).toEqual({ exists: true, type: 'collection', documents: 2 });
    expect(preview.needsConfirmation).toBe(true);
  });

  it('is refused on a read-only connection, with no host started', async () => {
    const sourceId = await choose(file('{"a":1}'));
    readOnly = true;
    await expect(
      imports.preview({
        ...target('people'),
        sourceId,
        read: reading('json'),
        mode: 'skip',
        bypassValidation: false,
      }),
    ).rejects.toMatchObject({ code: 'READ_ONLY' });
    expect(forks).toBe(0);
    expect(sent).toEqual([]);
  });

  it('refuses a view and a system collection', async () => {
    await db.createCollection('seen', { viewOn: 'people', pipeline: [] });
    await expect(previewOf(file('{"a":1}'), 'seen')).rejects.toThrow('into a view');
    await expect(previewOf(file('{"a":1}'), 'system.js')).rejects.toThrow('System collections');
  });

  it('refuses a name the server would not take for a new collection, with no host started', async () => {
    const before = forks;
    for (const name of ['a$b', 'a\0b', 'x'.repeat(255)]) {
      await expect(previewOf(file('{"a":1}'), name)).rejects.toThrow('does not take this');
    }
    expect(forks).toBe(before);
    expect(await db.listCollections().toArray()).toEqual([]);
  });

  it('refuses a mapping that cannot make one document', async () => {
    const columns = [
      { column: 0, target: 'a', type: 'string' as const },
      { column: 1, target: 'a.b', type: 'string' as const },
    ];
    await expect(
      previewOf(file('x,y\n1,2\n', 'a.csv'), 'people', 'skip', reading('csv', { columns })),
    ).rejects.toThrow('Two fields clash');
    await expect(
      previewOf(file('x,y\n1,2\n', 'a.csv'), 'people', 'skip', reading('csv')),
    ).rejects.toThrow('at least one column');
  });
});

describe('a run', () => {
  it('keeps every type exactly', async () => {
    const text =
      '{"_id":1,"long":{"$numberLong":"9007199254740993"},"dec":{"$numberDecimal":"1.10"},"f":1.0}';
    const { report } = await imported(file(text), 'people');
    expect(report).toMatchObject({ written: 1, failed: 0, errorCode: null });
    const raw = await db
      .collection('people')
      .findOne({}, { promoteValues: false, promoteLongs: false });
    expect(raw?.['long']).toEqual(Long.fromString('9007199254740993'));
    expect((raw?.['dec'] as Decimal128).toString()).toBe('1.10');
  });

  it('imports CSV by its mapping', async () => {
    const columns = [
      { column: 0, target: '_id', type: 'int32' as const },
      { column: 1, target: 'who.name', type: 'string' as const },
    ];
    const path = file('id,name\n1,Ann\n2,Bo\n', 'people.csv');
    const { report } = await imported(path, 'people', 'skip', reading('csv', { columns }));
    expect(report).toMatchObject({ written: 2, withoutId: 0 });
    expect(await stored('people')).toEqual([
      { _id: 1, who: { name: 'Ann' } },
      { _id: 2, who: { name: 'Bo' } },
    ]);
  });

  it('counts documents that a run again would insert again', async () => {
    const { report } = await imported(file('{"a":1}\n{"_id":2}\n'), 'people');
    expect(report).toMatchObject({ written: 2, withoutId: 1 });
  });

  it('finishes a stopped import when run again with skip', async () => {
    await db.collection('people').insertOne({ _id: 1 as never, kept: true });
    const { report } = await imported(file('{"_id":1}\n{"_id":2}\n'), 'people');
    expect(report).toMatchObject({ written: 1, skipped: 1, failed: 0, errorCode: null });
    expect(await stored('people')).toEqual([{ _id: 1, kept: true }, { _id: 2 }]);
  });

  it('replaces and merges only with the collection’s name', async () => {
    await db.collection('people').insertOne({ _id: 1 as never, kept: true });
    sent = [];
    for (const mode of ['replace', 'merge'] as const) {
      const { previewId } = await previewOf(file('{"_id":1,"new":true}'), 'people', mode);
      for (const confirmation of [null, 'other', 'People']) {
        await expect(imports.run({ previewId, confirmation, check: false })).rejects.toThrow(
          'Type the collection name, people',
        );
      }
      expect(sent).toEqual([]);
    }
    await imported(file('{"_id":1,"new":true}'), 'people', 'merge');
    expect(await stored('people')).toEqual([{ _id: 1, kept: true, new: true }]);
    await imported(file('{"_id":1,"new":true}'), 'people', 'replace');
    expect(await stored('people')).toEqual([{ _id: 1, new: true }]);
  });

  it('runs once from a preview', async () => {
    const { previewId } = await previewOf(file('{"_id":1}'), 'people');
    const { job } = await imports.run({ previewId, confirmation: null, check: false });
    await expect(imports.run({ previewId, confirmation: null, check: false })).rejects.toThrow(
      'expired',
    );
    await ended(job);
    expect(await stored('people')).toEqual([{ _id: 1 }]);
  });

  it('runs only the last preview of a file', async () => {
    const sourceId = await choose(file('{"_id":1}'));
    const request = {
      ...target('people'),
      sourceId,
      read: reading('json'),
      bypassValidation: false,
    };
    const old = await imports.preview({ ...request, mode: 'skip' });
    await imports.preview({ ...request, mode: 'stop' });
    await expect(
      imports.run({ previewId: old.previewId, confirmation: null, check: false }),
    ).rejects.toThrow('expired');
  });

  it('does not run a preview that has expired', async () => {
    let now = 1_000;
    imports = new ImportService({
      writes,
      jobs,
      fork,
      logger,
      chooseFile: () => Promise.resolve(chosen),
      now: () => now,
    });
    const { previewId } = await previewOf(file('{"_id":1}'), 'people');
    now += 31 * 60_000;
    await expect(imports.run({ previewId, confirmation: null, check: false })).rejects.toThrow(
      'expired',
    );
  });

  it('refuses a file that changed after the preview', async () => {
    const path = file('{"_id":1}');
    const { previewId } = await previewOf(path, 'people');
    writeFileSync(path, '{"_id":2}');
    utimesSync(path, new Date(), new Date(Date.now() + 5_000));
    await expect(imports.run({ previewId, confirmation: null, check: false })).rejects.toThrow(
      'has changed',
    );
    expect(sent).toEqual([]);
  });

  it('turns to read-only mid-run: refused at the next batch, nothing more sent', async () => {
    const lines = Array.from({ length: 5_000 }, (_, id) => `{"_id":${id}}`).join('\n');
    const { previewId } = await previewOf(file(lines), 'people');
    const profile = vi.fn(() => Promise.resolve({ readOnly: sent.length > 0 }));
    Object.assign((writes as unknown as { options: object }).options, {
      profiles: { profile },
    });
    const batches = vi.spyOn(writes, 'writeBatch');
    const { job } = await imports.run({ previewId, confirmation: null, check: false });
    const { job: info, report } = await ended(job);
    expect(batches).toHaveBeenCalledTimes(2);
    expect(report).toMatchObject({ written: 1_000, errorCode: 'READ_ONLY' });
    expect(report.message).toContain('read-only');
    expect(info.state).toBe('failed');
    expect(sent).toHaveLength(1);
    expect(await db.collection('people').countDocuments()).toBe(1_000);
  });

  it('turns to read-only before it starts: nothing is sent', async () => {
    const { previewId } = await previewOf(file('{"_id":1}'), 'people');
    readOnly = true;
    const { job } = await imports.run({ previewId, confirmation: null, check: false });
    const { report } = await ended(job);
    expect(report).toMatchObject({ written: 0, errorCode: 'READ_ONLY' });
    expect(sent).toEqual([]);
  });
});

describe('what a report says', () => {
  it('lists faults from the file and from the server by their place in the file', async () => {
    const people = db.collection('people');
    await people.createIndex({ mail: 1 }, { unique: true, sparse: true });
    await people.insertOne({ _id: 100 as never, mail: 'taken' });
    const path = file(
      [
        '{"_id":1}',
        '{"_id":01}',
        '{"_id":3}',
        '{"_id":4,"mail":"taken"}',
        '{"_id":5}',
        '{"_id":100}',
      ].join('\n'),
    );
    const { report } = await imported(path, 'people');
    expect(report).toMatchObject({ written: 3, skipped: 1, failed: 2, errorCode: null });
    expect(report.failures.map(({ document, code }) => [document, code])).toEqual([
      [2, 'invalidNumber'],
      [4, 'duplicateKey'],
    ]);
  });

  it('keeps what came before a file that breaks, and says where', async () => {
    const { job, report } = await imported(file('{"_id":1}\n{"_id":2}\nnot json'), 'people');
    expect(report).toMatchObject({ written: 2, failed: 1, errorCode: 'FILE_FAULT' });
    expect(report.message).toBe('The file could not be read past document 3 (notADocument).');
    expect(job.state).toBe('failed');
    expect(await stored('people')).toHaveLength(2);
  });

  it('stop mode ends at a conflict, and at a bad document', async () => {
    await db.collection('people').insertOne({ _id: 2 as never });
    const conflict = await imported(file('{"_id":1}\n{"_id":2}\n{"_id":3}\n'), 'people', 'stop');
    expect(conflict.report).toMatchObject({ written: 1, failed: 1, errorCode: 'CONFLICT' });
    expect(await stored('people')).toEqual([{ _id: 1 }, { _id: 2 }]);

    const bad = await imported(file('{"_id":5}\n{"_id":06}\n{"_id":7}\n'), 'others', 'stop');
    expect(bad.report).toMatchObject({ written: 1, failed: 1, errorCode: 'FILE_FAULT' });
    expect(bad.report.message).toBe('Stopped at document 2: it is not valid.');
    expect(await stored('others')).toEqual([{ _id: 5 }]);
  });

  it('stop mode sends no batch after the one that met the conflict', async () => {
    await db.collection('people').insertOne({ _id: 5 as never });
    const lines = Array.from({ length: 5_000 }, (_, id) => `{"_id":${id}}`).join('\n');
    const { report } = await imported(file(lines), 'people', 'stop');
    expect(report).toMatchObject({ written: 5, failed: 1, errorCode: 'CONFLICT' });
    expect(await db.collection('people').countDocuments()).toBe(6);
  });

  it('holds no document values, and logs only counts and codes', async () => {
    const people = db.collection('people');
    await people.createIndex({ mail: 1 }, { unique: true, sparse: true });
    await people.insertOne({ _id: 100 as never, mail: 'MARKER-TAKEN' });
    const path = file('{"_id":1,"mail":"MARKER-TAKEN"}\n{"MARKER-KEY":01}\n', 'MARKER-NAME.json');
    const { report } = await imported(path, 'people');
    expect(report.failed).toBe(2);
    const { failures, errorCode } = report;
    expect(JSON.stringify({ failures, errorCode })).not.toContain('MARKER');
    const calls = [logger.debug, logger.info, logger.warn, logger.error].flatMap(
      (method) => vi.mocked(method).mock.calls,
    );
    expect(calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(calls)).not.toContain('MARKER');
    expect(JSON.stringify(calls)).not.toContain(dir);
  });

  it('sums up what a host that ended had finished', async () => {
    const { previewId } = await previewOf(file('{"_id":1}'), 'people');
    const dead = {
      postMessage: () => undefined,
      onMessage: (listener: (message: unknown) => void) => {
        setImmediate(() => {
          listener({ type: 'ready' });
          setImmediate(() => {
            listener({ type: 'not a message' });
          });
        });
      },
      onExit: () => undefined,
      kill: () => undefined,
    };
    Object.assign((imports as unknown as { options: object }).options, { fork: () => dead });
    const { job } = await imports.run({ previewId, confirmation: null, check: false });
    const { report } = await ended(job);
    expect(report).toMatchObject({ written: 0, errorCode: 'HOST_ENDED' });
    expect(report.message).toContain('stays written');
  });
});

describe('checking a whole file', () => {
  it('reads to the end and writes nothing, on any fault', async () => {
    const lines = ['{"_id":1}', '{"_id":02}', '{"_id":3}', '{"u":{"$undefined":true}}'];
    const { previewId } = await previewOf(file(lines.join('\n')), 'people');
    const { job } = await imports.run({ previewId, confirmation: null, check: true });
    expect(job.kind).toBe('check');
    const { job: info, report } = await ended(job);
    expect(info).toMatchObject({ state: 'succeeded', documents: 4 });
    expect(report).toMatchObject({ written: 0, failed: 2, errorCode: null });
    expect(report.failures.map(({ document }) => document)).toEqual([2, 4]);
    expect(sent).toEqual([]);
    expect(await db.listCollections().toArray()).toEqual([]);
  });

  it('needs no confirmation, and the preview still runs afterwards', async () => {
    const { previewId } = await previewOf(file('{"_id":1}'), 'people', 'replace');
    const { job } = await imports.run({ previewId, confirmation: null, check: true });
    await ended(job);
    const run = await imports.run({ previewId, confirmation: 'people', check: false });
    expect((await ended(run.job)).report).toMatchObject({ written: 1 });
  });
});

describe('a large file', () => {
  it('imports every document, with progress that reaches the file’s size', async () => {
    const TOTAL = 120_000;
    const lines = Array.from({ length: TOTAL }, (_, id) => `{"_id":${id},"v":"${id}"}`);
    const path = file(lines.join('\n'));
    const { previewId } = await previewOf(path, 'people');
    const { job } = await imports.run({ previewId, confirmation: null, check: false });
    const { job: info, report } = await ended(job);
    expect(report).toMatchObject({ written: TOTAL, failed: 0, errorCode: null });
    expect(info).toMatchObject({ documents: TOTAL, state: 'succeeded' });
    expect(info.bytes).toBe(info.totalBytes);
    expect(await db.collection('people').countDocuments()).toBe(TOTAL);
  }, 120_000);
});

describe('cancelling', () => {
  const point = (mode: 'alwaysOn' | 'off') =>
    client.db('admin').command({ configureFailPoint: 'hangDuringBatchInsert', mode });

  const operations = (comment: string) =>
    client
      .db('admin')
      .aggregate([
        { $currentOp: { allUsers: false, idleConnections: false } },
        { $match: { 'command.comment': comment } },
      ])
      .toArray();

  it('kills the batch on the server, and it leaves; what was written stays', async () => {
    const lines = Array.from({ length: 5_000 }, (_, id) => `{"_id":${id}}`).join('\n');
    const { previewId } = await previewOf(file(lines), 'people');
    await point('alwaysOn');
    try {
      const { job } = await imports.run({ previewId, confirmation: null, check: false });
      const comment = `burrowly-import:${job.jobId}`;
      await vi.waitFor(async () => {
        expect(await operations(comment)).toHaveLength(1);
      });
      expect(jobs.cancel(job.jobId)).toEqual({ cancelled: true });
      await vi.waitFor(async () => {
        const [operation] = await operations(comment);
        expect(operation?.['killPending']).toBe(true);
      });
      await point('off');
      await vi.waitFor(async () => {
        expect(await operations(comment)).toEqual([]);
      });
      const { job: info, report } = await ended(job);
      expect(info.state).toBe('cancelled');
      expect(report.errorCode).toBe('CANCELLED');
      expect(sent).toHaveLength(1);
      expect(await db.collection('people').countDocuments()).toBe(report.written);
    } finally {
      await point('off');
    }
  });

  it('stops a check', async () => {
    const lines = Array.from({ length: 200_000 }, (_, id) => `{"_id":${id}}`).join('\n');
    const { previewId } = await previewOf(file(lines), 'people');
    const { job } = await imports.run({ previewId, confirmation: null, check: true });
    jobs.cancel(job.jobId);
    const { job: info } = await ended(job);
    expect(info.state).toBe('cancelled');
    expect(info.documents).toBeLessThan(200_000);
  });
});
