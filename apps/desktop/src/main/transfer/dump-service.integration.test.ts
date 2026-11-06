// SPDX-License-Identifier: GPL-3.0-or-later

import { execFile, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { DumpForm, DumpRequest, JobInfo, JobReport } from '@burrowly/shared';
import { Binary, Decimal128, Double, Long, MongoClient, type Db, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { Exporter } from '../query/exporter';
import { startMongod } from '../test-mongod';
import type { DataChild } from './data-host-process';
import { DumpService } from './dump-service';
import { JobRunner } from './job-runner';
import { forkTestDataHost } from './test-data-host';

/*
 * Whole dumps against a real mongod, with the data host's real tasks, read
 * back by the real mongorestore. `pnpm test:integration`. MongoDB's tools are
 * used to check our files and are not shipped; without them the round trips
 * are skipped locally, and fail in CI.
 */

const run = promisify(execFile);
const hasTools = spawnSync('mongorestore', ['--version']).status === 0;
if (!hasTools && process.env['CI']) throw new Error('CI needs mongorestore for these tests.');

const CONNECTION_ID = '00000000-0000-4000-8000-000000000001';
const SOURCE = 'shop';
const MANY = 5_000;
const WRITE_COMMANDS = new Set(['insert', 'update', 'delete', 'create', 'drop', 'createIndexes']);

type AnyId = Document & { _id: unknown };

let server: MongoMemoryServer;
let client: MongoClient;
let source: Db;
let dir: string;
let uri: string;
let sent: string[] = [];
let logger: ReturnType<typeof makeLogger>;
let finished: Map<string, () => void>;
let onJob: (job: JobInfo) => void;
let jobs: JobRunner;
let operations: ReadOperations;
let fork: () => DataChild;
let target: string | null;
let dumps: DumpService;

const hex = (documents: readonly Uint8Array[]) =>
  documents.map((bytes) => Buffer.from(bytes).toString('hex'));

const rawDocuments = (db: Db, name: string) =>
  db
    .collection(name)
    .find<Uint8Array>({}, { raw: true, sort: { _id: 1 } })
    .toArray();

const request = (form: DumpForm, gzip = false, collection: string | null = null): DumpRequest => ({
  connectionId: CONNECTION_ID,
  database: SOURCE,
  collection,
  form,
  gzip,
});

async function ended(job: JobInfo): Promise<{ job: JobInfo; report: JobReport }> {
  await new Promise<void>((resolve) => {
    if (jobs.result(job.jobId).report) resolve();
    else finished.set(job.jobId, resolve);
  });
  const { job: info, report } = jobs.result(job.jobId);
  if (!report) throw new Error('no report');
  return { job: info, report };
}

async function dumped(path: string, asked: DumpRequest) {
  target = path;
  const { job } = await dumps.start(asked);
  if (!job) throw new Error('no job');
  return ended(job);
}

const tool = (name: string, ...args: string[]) =>
  run(name, [`--uri=${uri}`, ...args], { maxBuffer: 1 << 24 }).catch(
    (error: { stderr: string }) => {
      throw new Error(error.stderr.slice(-2000));
    },
  );

const restoreInto = (name: string) => [`--nsFrom=${SOURCE}.*`, `--nsTo=${name}.*`];

const namesIn = async (db: Db) =>
  (await db.listCollections({}, { nameOnly: true }).toArray())
    .map(({ name }) => name)
    .filter((name) => !name.startsWith('system.'))
    .sort();

const indexNames = async (db: Db, name: string) =>
  (await db.collection(name).indexes()).map((index) => index.name).sort();

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'burrowly-dump-service-'));
  server = await startMongod();
  uri = server.getUri();
  client = await MongoClient.connect(uri, { monitorCommands: true });
  client.on('commandStarted', ({ commandName }) => sent.push(commandName));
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
    Array.from({ length: MANY }, (_, n) => ({ _id: n, label: `item ${n}`, pad: 'x'.repeat(500) })),
  );
  await many.createIndex({ label: 1 }, { unique: true, name: 'label_unique' });
  await source.createCollection('empty');
  await source.createCollection('strict', {
    validator: { $jsonSchema: { required: ['must'] } },
  });
  await source.collection<AnyId>('strict').insertOne({ _id: 1, must: true });
  await source.collection<AnyId>('sp ace/é').insertOne({ _id: 'weird' });
  await source.createCollection('small_many', {
    viewOn: 'many',
    pipeline: [{ $match: { _id: { $lt: 10 } } }],
  });
  await source.createCollection('ticks', { timeseries: { timeField: 't', metaField: 'm' } });
  await source.collection('ticks').insertMany([
    { t: new Date(1_700_000_000_000), m: 1, x: 1 },
    { t: new Date(1_700_000_001_000), m: 1, x: 2 },
  ]);
  await source.collection<AnyId>('system.js').insertOne({ _id: 'kept', value: 'x' });
});

afterAll(async () => {
  await client?.close();
  await server?.stop();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  sent = [];
  logger = makeLogger();
  finished = new Map();
  onJob = () => undefined;
  target = null;
  fork = forkTestDataHost;
  jobs = new JobRunner({
    logger,
    send: (job) => {
      onJob(job);
      if (job.state !== 'running' && job.state !== 'cancelling') finished.get(job.jobId)?.();
    },
  });
  operations = new ReadOperations({
    sessions: { client: () => client },
    logger,
  });
  dumps = new DumpService({
    operations,
    jobs,
    chooseTarget: () => Promise.resolve(target),
    fork: () => fork(),
    toolVersion: 'burrowly-test',
    logger,
  });
});

const ALL_COLLECTIONS = ['empty', 'many', 'small_many', 'sp ace/é', 'strict', 'ticks', 'types'];

describe.skipIf(!hasTools)('mongorestore reads what a dump writes', () => {
  const expectWhole = async (name: string) => {
    const back = client.db(name);
    expect(await namesIn(back)).toEqual(ALL_COLLECTIONS);
    for (const collection of ['many', 'types', 'strict', 'sp ace/é', 'empty']) {
      expect(hex(await rawDocuments(back, collection))).toEqual(
        hex(await rawDocuments(source, collection)),
      );
    }
    expect(await indexNames(back, 'many')).toEqual(await indexNames(source, 'many'));
    const strict = await back.listCollections({ name: 'strict' }).next();
    expect(strict).toMatchObject({
      options: { validator: { $jsonSchema: { required: ['must'] } } },
    });
    const view = await back.listCollections({ name: 'small_many' }).next();
    expect(view).toMatchObject({ type: 'view', options: { viewOn: 'many' } });
    expect(await back.collection('small_many').countDocuments()).toBe(10);
    const ticks = await back.listCollections({ name: 'ticks' }).next();
    expect(ticks).toMatchObject({ type: 'timeseries' });
    expect(await back.collection('ticks').countDocuments()).toBe(2);
    await back.dropDatabase();
  };

  it('as an archive', async () => {
    const path = join(dir, 'plain.archive');
    const { report } = await dumped(path, request('archive'));
    expect(report).toMatchObject({ errorCode: null, written: MANY + 4 });
    await tool('mongorestore', `--archive=${path}`, ...restoreInto('fromArchive'));
    await expectWhole('fromArchive');
  });

  it('as a compressed archive', async () => {
    const path = join(dir, 'packed.archive.gz');
    await dumped(path, request('archive', true));
    await tool('mongorestore', '--gzip', `--archive=${path}`, ...restoreInto('fromPacked'));
    await expectWhole('fromPacked');
  });

  it('as a folder', async () => {
    const path = join(dir, 'plain-dump');
    await dumped(path, request('directory'));
    expect(readdirSync(path)).toEqual([SOURCE]);
    await tool('mongorestore', `--dir=${path}`, ...restoreInto('fromFolder'));
    await expectWhole('fromFolder');
  });

  it('as a compressed folder', async () => {
    const path = join(dir, 'packed-dump');
    await dumped(path, request('directory', true));
    await tool('mongorestore', '--gzip', `--dir=${path}`, ...restoreInto('fromPackedFolder'));
    await expectWhole('fromPackedFolder');
  });

  it('as one collection, with nothing else in the dump', async () => {
    const path = join(dir, 'one.archive');
    const { report } = await dumped(path, request('archive', false, 'many'));
    expect(report.written).toBe(MANY);
    await tool('mongorestore', `--archive=${path}`, ...restoreInto('fromOne'));
    const back = client.db('fromOne');
    expect(await namesIn(back)).toEqual(['many']);
    expect(hex(await rawDocuments(back, 'many'))).toEqual(hex(await rawDocuments(source, 'many')));
    await back.dropDatabase();
  });

  it('as one time-series collection', async () => {
    const path = join(dir, 'ticks-dump');
    await dumped(path, request('directory', false, 'ticks'));
    await tool('mongorestore', `--dir=${path}`, ...restoreInto('fromTicks'));
    const back = client.db('fromTicks');
    expect(await back.collection('ticks').countDocuments()).toBe(2);
    await back.dropDatabase();
  });

  it('as a .bson file from an export', async () => {
    const path = join(dir, 'exported.bson');
    const exporter = new Exporter({ fork, operations, logger, onProgress: () => undefined });
    await exporter.export(
      {
        exportId: 'bson-round-trip',
        connectionId: CONNECTION_ID,
        database: SOURCE,
        collection: 'types',
        query: { filter: '', projection: '', skip: 0, limit: 0, script: '' },
        sort: [],
        format: 'bson',
        jsonMode: 'relaxed',
        formulaProtection: false,
      },
      path,
    );
    await tool('mongorestore', '--db=fromBson', '--collection=types', path);
    const back = client.db('fromBson');
    expect(hex(await rawDocuments(back, 'types'))).toEqual(
      hex(await rawDocuments(source, 'types')),
    );
    await back.dropDatabase();
  });
});

describe('a dump', () => {
  it('sends the server no writes', async () => {
    await dumped(join(dir, 'reads.archive'), request('archive'));
    expect(sent.filter((name) => WRITE_COMMANDS.has(name))).toEqual([]);
  });

  it('says how many system collections it left out', async () => {
    const { report } = await dumped(join(dir, 'left.archive'), request('archive'));
    expect(report.message).toMatch(/^\d+ system collections left out\.$/);
  });

  it('shows its progress as a share of the data', async () => {
    const seen: JobInfo[] = [];
    onJob = (job) => seen.push(job);
    await dumped(join(dir, 'progress.archive'), request('archive'));
    const last = seen.at(-1);
    expect(last).toMatchObject({ kind: 'dump', state: 'succeeded', documents: MANY + 4 });
    expect(last?.totalBytes).toBeGreaterThan(0);
    expect(last?.bytes).toBeGreaterThan(0);
  });

  it('writes nothing when the Save dialog is closed', async () => {
    target = null;
    expect(await dumps.start(request('archive'))).toEqual({ path: null, job: null });
    expect(jobs.list()).toEqual([]);
  });

  it('is at its final path only when it is whole', async () => {
    const path = join(dir, 'whole.archive');
    let during: boolean | undefined;
    onJob = (job) => {
      if (job.state === 'running' && job.documents > 0) during ??= existsSync(path);
    };
    await dumped(path, request('archive', false, 'many'));
    expect(during).toBe(false);
    expect(existsSync(path)).toBe(true);
    expect(existsSync(`${path}.partial`)).toBe(false);
  });

  it('is readable by the user only', async () => {
    const path = join(dir, 'private-dump');
    await dumped(path, request('directory', false, 'types'));
    expect(statSync(path).mode & 0o077).toBe(0);
    expect(statSync(join(path, SOURCE)).mode & 0o077).toBe(0);
    expect(statSync(join(path, SOURCE, 'types.bson')).mode & 0o077).toBe(0);
  });

  it.each(['archive', 'directory'] as const)('leaves nothing when cancelled: %s', async (form) => {
    const path = join(dir, `cancelled-${form}`);
    onJob = (job) => {
      if (job.state === 'running' && job.documents > 0) jobs.cancel(job.jobId);
    };
    const { job } = await dumped(path, request(form, false, 'many'));
    expect(job.state).toBe('cancelled');
    expect(existsSync(path)).toBe(false);
    expect(existsSync(`${path}.partial`)).toBe(false);
  });

  it('leaves nothing when the host crashes', async () => {
    fork = () => {
      const child = forkTestDataHost();
      let exit: (code: number) => void = () => undefined;
      return {
        ...child,
        onExit: (listener) => {
          exit = listener;
        },
        postMessage: (message) => {
          if (message.type === 'batch') exit(1);
          else child.postMessage(message);
        },
      };
    };
    const path = join(dir, 'crashed.archive');
    const { job, report } = await dumped(path, request('archive', false, 'many'));
    expect(job.state).toBe('failed');
    expect(report.message).toContain('No files were kept');
    expect(existsSync(path)).toBe(false);
    expect(existsSync(`${path}.partial`)).toBe(false);
  });

  it('keeps nothing when the host says it wrote less than it was sent', async () => {
    fork = () => {
      const child = forkTestDataHost();
      return {
        ...child,
        onMessage: (listener) => {
          child.onMessage((message) => {
            const done = message as { type: string; summary?: { documents: number } };
            if (done.type === 'done' && done.summary) done.summary.documents -= 1;
            listener(message);
          });
        },
      };
    };
    const path = join(dir, 'short.archive');
    const { job } = await dumped(path, request('archive', false, 'many'));
    expect(job.state).toBe('failed');
    expect(existsSync(path)).toBe(false);
    expect(existsSync(`${path}.partial`)).toBe(false);
  });

  it('says why a file cannot be written, without saying where', async () => {
    const path = join(dir, 'no-such-folder', 'secret-name.archive');
    const { job, report } = await dumped(path, request('archive', false, 'types'));
    expect(job.state).toBe('failed');
    expect(report.message).toBe('The dump could not be written (ENOENT).');
  });

  it('never writes over a folder, and never removes it', async () => {
    const path = join(dir, 'taken');
    mkdirSync(path);
    writeFileSync(join(path, 'mine.txt'), 'keep me');
    const { report } = await dumped(path, request('directory', false, 'types'));
    expect(report.message).toContain('already exists');
    expect(readdirSync(path)).toEqual(['mine.txt']);
  });

  it('leaves an unfinished dump it did not make', async () => {
    const path = join(dir, 'other');
    mkdirSync(`${path}.partial`);
    writeFileSync(join(`${path}.partial`, 'mine.txt'), 'keep me');
    const { report } = await dumped(path, request('directory', false, 'types'));
    expect(report.message).toContain('unfinished dump');
    expect(readdirSync(`${path}.partial`)).toEqual(['mine.txt']);
  });

  it('sends names a folder cannot hold to an archive', async () => {
    const db = client.db('cases');
    await db.collection<AnyId>('Case').insertOne({ _id: 1 });
    await db.collection<AnyId>('case').insertOne({ _id: 2 });
    const asked = { ...request('directory'), database: 'cases' };
    const folder = join(dir, 'cases-dump');
    const { report } = await dumped(folder, asked);
    expect(report.message).toContain('Dump to an archive');
    expect(existsSync(`${folder}.partial`)).toBe(false);
    const file = join(dir, 'cases.archive');
    expect((await dumped(file, { ...asked, form: 'archive' })).report.written).toBe(2);
    await db.dropDatabase();
  });

  it('refuses what Restore could not bring back, before asking where', async () => {
    const chooseTarget = vi.fn();
    const refusing = new DumpService({
      operations,
      jobs,
      chooseTarget,
      fork,
      toolVersion: 'burrowly-test',
      logger,
    });
    for (const database of ['admin', 'config', 'local']) {
      await expect(refusing.start({ ...request('archive'), database })).rejects.toThrow(
        'System databases',
      );
    }
    await expect(refusing.start(request('archive', false, 'system.js'))).rejects.toThrow(
      'System collections',
    );
    expect(chooseTarget).not.toHaveBeenCalled();
  });

  it('runs two at once, and refuses a third', async () => {
    target = join(dir, 'first.archive');
    const first = await dumps.start(request('archive', false, 'many'));
    target = join(dir, 'second.archive');
    const second = await dumps.start(request('archive', false, 'many'));
    await expect(dumps.start(request('archive'))).rejects.toThrow('Two dumps');
    for (const { job } of [first, second]) if (job) await ended(job);
    target = join(dir, 'third.archive');
    expect((await dumps.start(request('archive', false, 'types'))).job).not.toBeNull();
  });

  it('logs counts, and no names or paths', async () => {
    await dumped(join(dir, 'secret-file.archive'), request('archive'));
    const logged = JSON.stringify(logger);
    const lines = JSON.stringify(vi.mocked(logger.info).mock.calls);
    expect(lines).toContain('dump.completed');
    for (const text of ['secret-file', SOURCE, 'sp ace', 'many']) {
      expect(lines).not.toContain(text);
      expect(logged).not.toContain(text);
    }
  });
});
