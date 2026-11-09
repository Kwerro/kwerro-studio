// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { IpcChannel, JobInfo } from '@burrowly/shared';
import { BSON, MongoClient, type Db, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadOperations } from '../browse/read-operations';
import { WriteService } from '../edit/write-service';
import { createIpcHandler, type IpcHandler } from '../ipc/create-handler';
import { createLogger, type Logger } from '../logger';
import { Exporter } from '../query/exporter';
import { startMongod } from '../test-mongod';
import { DumpService } from './dump-service';
import { GridfsService } from './gridfs-service';
import { ImportService } from './import-service';
import { JobRunner } from './job-runner';
import { RestoreService } from './restore-service';
import { forkTestDataHost } from './test-data-host';

/*
 * Where what a user moves must never be. Every import, check, export, dump
 * and restore here carries markers: in document values, in field names, in
 * the path of each file and folder, in collection names and in what the
 * server says when it refuses a document. The real logger at its lowest
 * level, the console, progress events, IPC results and reports are recorded,
 * and the files left behind are listed, then all of it is searched. "the
 * recorders" proves each place sees what passes through it, so an empty
 * search means something. `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000088';
/** In document values, and so in what the server quotes of a duplicate key. */
const VALUE = 'vAlue-Q7m4';
/** In field names, and so in what the server says of a validation failure. */
const FIELD = 'fIeld_K3p8';
/** In the folder that holds every file the user chooses. The renderer never holds a path. */
const PATH = 'pAth-W8z2';
/** In file names. The renderer shows a chosen file's own name, so results may hold it. */
const FILE = 'fIle-B6d3';
/** In collection names. A job's progress names its collection, so events may hold it. */
const NAME = 'nAme_R2v6';
/** Only the server holds this: a validator's description, which it quotes when it refuses. */
const SERVER = 'sErver-T5n1';

const SOURCE = `leak_${NAME}`;
const TARGET = `leak_back_${NAME}`;
const COLLECTION = `items_${NAME}`;

/** A marker as written, and as bytes a log might carry it in. */
const forms = (marker: string) => [
  marker,
  Buffer.from(marker).toString('hex'),
  Buffer.from(marker).toString('base64'),
  Array.from(Buffer.from(marker)).join(','),
];

/** Bytes are recorded as the text they hold, so that a document sent as bytes is found too. */
const asText = (_key: string, value: unknown): unknown => {
  if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8');
  const buffer = value as { type?: unknown; data?: unknown } | null;
  if (buffer?.type === 'Buffer' && Array.isArray(buffer.data)) {
    return Buffer.from(buffer.data as number[]).toString('utf8');
  }
  return value;
};

let server: MongoMemoryServer;
let client: MongoClient;
let dir: string;

beforeAll(async () => {
  server = await startMongod({ instance: { args: ['--setParameter', 'enableTestCommands=1'] } });
  client = new MongoClient(server.getUri());
  await client.connect();
}, 180_000);

afterAll(async () => {
  await client?.close();
  await server?.stop();
});

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), `burrowly-leaks-${PATH}-`));
  await client.db(SOURCE).dropDatabase();
  await client.db(TARGET).dropDatabase();
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const documents = (count: number, from = 0): Document[] =>
  Array.from({ length: count }, (_, at) => ({
    _id: `${VALUE}-${from + at}`,
    [FIELD]: `${VALUE} ${from + at}`,
    nested: { [FIELD]: VALUE },
  }));

/** Every place data could reach, recorded, and the services that move it. */
function recorded() {
  const seen = {
    logs: [] as string[],
    console: [] as string[],
    events: [] as string[],
    responses: [] as string[],
  };
  const record = (place: string[]) => (value: unknown) =>
    void place.push(JSON.stringify(value, asText));
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => record(seen.console)(args));
  }
  const logger: Logger = createLogger('debug', (line) => seen.logs.push(line));

  const finished = new Map<string, () => void>();
  const done = new Set<string>();
  const jobs = new JobRunner({
    logger,
    send: (job) => {
      record(seen.events)(job);
      if (job.finishedAt === null) return;
      done.add(job.jobId);
      queueMicrotask(() => finished.get(job.jobId)?.());
    },
  });
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  const writes = new WriteService({
    profiles: { profile: () => Promise.resolve({ readOnly: false }) } as never,
    operations,
    logger,
  });
  /** What the next Open or Save dialog answers. */
  const chosen = { path: null as string | null };
  const choice = () => Promise.resolve(chosen.path);
  const imports = new ImportService({
    writes,
    jobs,
    fork: forkTestDataHost,
    logger,
    chooseFile: choice,
  });
  const dumps = new DumpService({
    operations,
    jobs,
    chooseTarget: choice,
    fork: forkTestDataHost,
    toolVersion: 'leaks',
    logger,
  });
  const restores = new RestoreService({
    writes,
    jobs,
    fork: forkTestDataHost,
    logger,
    chooseSource: choice,
  });
  const gridfs = new GridfsService({
    operations,
    writes,
    jobs,
    fork: forkTestDataHost,
    logger,
    chooseFile: choice,
    chooseTarget: choice,
  });
  const exporter = new Exporter({
    operations,
    logger,
    fork: forkTestDataHost,
    onProgress: record(seen.events),
  });

  /**
   * Calls a channel as the renderer would, through the same wrapper and
   * checks. Paths main hands back on purpose, where a file was saved, are
   * left out of what is searched.
   */
  async function call<C extends IpcChannel>(
    channel: C,
    handler: IpcHandler<C>,
    request: unknown,
  ): Promise<Awaited<ReturnType<IpcHandler<C>>>> {
    const handle = createIpcHandler(channel, handler, { logger, isTrustedSender: () => true });
    const result = await handle({ senderUrl: 'app://burrowly' }, request);
    seen.responses.push(
      JSON.stringify(result, (key, value: unknown) => (key === 'path' ? '' : asText(key, value))),
    );
    if (!result.ok) throw new Error(result.error.message);
    return result.data as Awaited<ReturnType<IpcHandler<C>>>;
  }

  /** Waits for a job to end, and reads its report as the renderer would. */
  async function ended(job: JobInfo | null) {
    if (!job) throw new Error('no job');
    await new Promise<void>((resolve) => {
      if (done.has(job.jobId)) resolve();
      else finished.set(job.jobId, resolve);
    });
    const { report } = await call('jobs:result', ({ jobId }) => jobs.result(jobId), {
      jobId: job.jobId,
    });
    if (!report) throw new Error('no report');
    return report;
  }

  /** What each place holds, and every file under the test's folder by its path there. */
  const places = (): Record<string, string> => ({
    ...Object.fromEntries(Object.entries(seen).map(([name, held]) => [name, held.join('\n')])),
  });

  /** The places, of those named, that hold any form of a marker. */
  const leaks = (markers: string[], where: (keyof typeof seen)[]): string[] =>
    where.filter((name) =>
      markers.some((marker) => forms(marker).some((form) => places()[name]?.includes(form))),
    );

  return {
    seen,
    logger,
    jobs,
    imports,
    dumps,
    restores,
    exporter,
    gridfs,
    writes,
    chosen,
    call,
    ended,
    places,
    leaks,
  };
}

type Recorded = ReturnType<typeof recorded>;

/** Files under the test's folder, by their path there. */
function filesIn(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .sort();
}

/** Logs and the console may hold no marker; events and results no path or server words. */
async function expectNoLeaks({ leaks }: Recorded): Promise<void> {
  expect(leaks([VALUE, FIELD, PATH, FILE, NAME, SERVER], ['logs', 'console'])).toEqual([]);
  expect(leaks([VALUE, FIELD, PATH, FILE, SERVER], ['events'])).toEqual([]);
  expect(leaks([PATH], ['responses'])).toEqual([]);
  await Promise.resolve();
}

async function seedSource(count = 300): Promise<Db> {
  const db = client.db(SOURCE);
  await db.collection(COLLECTION).insertMany(documents(count));
  await db.collection(COLLECTION).createIndex({ [FIELD]: 1 }, { name: `by_${FIELD}` });
  await db.createCollection(`view_${NAME}`, {
    viewOn: COLLECTION,
    pipeline: [{ $match: { [FIELD]: { $exists: true } } }],
  });
  return db;
}

/** A collection whose validator the server quotes, field names and all, when it refuses. */
async function strictTarget(): Promise<void> {
  await client.db(TARGET).createCollection(COLLECTION, {
    validator: {
      $jsonSchema: {
        required: [FIELD],
        properties: { [FIELD]: { bsonType: 'string', description: SERVER } },
      },
    },
  });
  await client
    .db(TARGET)
    .collection(COLLECTION)
    .insertOne({ _id: `${VALUE}-0` as never, [FIELD]: 'kept' });
}

const exportRequest = (format: 'json' | 'csv' | 'bson') => ({
  exportId: randomUUID(),
  connectionId: CONNECTION_ID,
  database: SOURCE,
  collection: COLLECTION,
  query: { filter: '', projection: '', skip: 0, limit: 0, script: '' },
  sort: [],
  format,
  jsonMode: 'relaxed',
  formulaProtection: false,
});

describe('the recorders', () => {
  it('see what passes through each place', async () => {
    const recorder = recorded();
    const { seen, logger, imports, chosen, call, ended } = recorder;
    const canary = 'canary-Hx4';
    logger.debug('test.canary', { canary });
    console.warn(canary);
    const path = join(dir, `${FILE}.json`);
    writeFileSync(
      path,
      documents(3)
        .map((document) => JSON.stringify(document))
        .join('\n'),
    );
    chosen.path = path;
    const { source } = await call('import:choose-file', () => imports.chooseFile(), {});
    if (!source) throw new Error('nothing chosen');
    await call('import:inspect', (request) => imports.inspect(request), {
      sourceId: source.sourceId,
      format: null,
      delimiter: null,
      header: true,
      ownExport: false,
    });
    const preview = await call('import:preview', (request) => imports.preview(request), {
      sourceId: source.sourceId,
      connectionId: CONNECTION_ID,
      database: SOURCE,
      collection: COLLECTION,
      read: {
        format: 'json',
        delimiter: ',',
        header: true,
        ownExport: false,
        columns: [],
        fields: [],
      },
      mode: 'stop',
      bypassValidation: false,
    });
    await ended(
      (
        await call('import:run', (request) => imports.run(request), {
          previewId: preview.previewId,
          confirmation: null,
          check: false,
        })
      ).job,
    );

    const held = recorder.places();
    expect(held['logs']).toContain(canary);
    expect(held['console']).toContain(canary);
    expect(held['events']).toContain(NAME);
    // The preview shows the file's first documents, and its source the file's name.
    expect(held['responses']).toContain(VALUE);
    expect(held['responses']).toContain(FIELD);
    expect(held['responses']).toContain(FILE);
    expect(seen.logs.some((line) => line.includes('jobs.finished'))).toBe(true);
    expect(filesIn(dir)).toEqual([`${FILE}.json`]);
  });
});

type ImportRead = {
  format: 'json' | 'csv' | 'bson';
  delimiter: ',';
  header: boolean;
  ownExport: boolean;
  columns: { column: number; target: string; type: 'auto' | 'string' }[];
  fields: { source: string; target: string | null }[];
};

const jsonRead: ImportRead = {
  format: 'json',
  delimiter: ',',
  header: true,
  ownExport: false,
  columns: [],
  fields: [],
};

/** Chooses, inspects, previews and runs an import into the strict collection. */
async function importInto(
  recorder: Recorded,
  path: string,
  read: ImportRead,
  mode: 'stop' | 'skip' | 'replace' | 'merge',
  check = false,
) {
  const { imports, chosen, call, ended } = recorder;
  chosen.path = path;
  const { source } = await call('import:choose-file', () => imports.chooseFile(), {});
  if (!source) throw new Error('nothing chosen');
  await call('import:inspect', (request) => imports.inspect(request), {
    sourceId: source.sourceId,
    format: read.format,
    delimiter: null,
    header: read.header,
    ownExport: false,
  });
  const preview = await call('import:preview', (request) => imports.preview(request), {
    sourceId: source.sourceId,
    connectionId: CONNECTION_ID,
    database: TARGET,
    collection: COLLECTION,
    read,
    mode,
    bypassValidation: false,
  });
  const { job } = await call('import:run', (request) => imports.run(request), {
    previewId: preview.previewId,
    confirmation: preview.needsConfirmation ? COLLECTION : null,
    check,
  });
  return ended(job);
}

describe('imports', () => {
  it('of JSON, with documents the server refuses and quotes, log none of them', async () => {
    const recorder = recorded();
    await strictTarget();
    const lines = [
      ...documents(5).map((document) => JSON.stringify(document)),
      JSON.stringify({ _id: `${VALUE}-bad`, [FIELD]: 7 }),
      `{ "${FIELD}": "${VALUE}" `,
    ];
    const path = join(dir, `${FILE}.json`);
    writeFileSync(path, lines.join('\n'));
    // Skip leaves the duplicate, and the validator refuses the number.
    const skipped = await importInto(recorder, path, jsonRead, 'skip');
    expect(skipped).toMatchObject({ written: 4, skipped: 1 });
    expect(skipped.failures.map(({ code }) => code)).toContain('validation');
    // Stop ends at the duplicate, with the server's words in the report.
    await client
      .db(TARGET)
      .collection(COLLECTION)
      .deleteMany({ _id: { $ne: `${VALUE}-0` } as never });
    const stopped = await importInto(recorder, path, jsonRead, 'stop');
    expect(stopped.errorCode).not.toBeNull();
    expect(recorder.places()['responses']).toContain(VALUE);
    await expectNoLeaks(recorder);
  });

  it('of CSV, and a check of it, log none of the file', async () => {
    const recorder = recorded();
    await strictTarget();
    const path = join(dir, `${FILE}.csv`);
    writeFileSync(
      path,
      [`_id,${FIELD}`, `${VALUE}-1,${VALUE} one`, `${VALUE}-2,"${VALUE} "two`, `${VALUE}-3`].join(
        '\n',
      ),
    );
    const read: ImportRead = {
      ...jsonRead,
      format: 'csv',
      columns: [
        { column: 0, target: '_id', type: 'string' },
        { column: 1, target: FIELD, type: 'string' },
      ],
    };
    const checked = await importInto(recorder, path, read, 'skip', true);
    expect(checked.failed).toBeGreaterThan(0);
    const imported = await importInto(recorder, path, read, 'skip');
    expect(imported.written).toBe(1);
    await expectNoLeaks(recorder);
  });
});

describe('exports', () => {
  it('to JSON, CSV and BSON log none of the documents or the files', async () => {
    const recorder = recorded();
    await seedSource();
    const { exporter, chosen, call } = recorder;
    for (const format of ['json', 'csv', 'bson'] as const) {
      chosen.path = join(dir, `${FILE}.${format}`);
      const { documents: count } = await call(
        'export:start',
        async (request) => {
          const path = chosen.path;
          if (!path) return { path: null, documents: 0 };
          return exporter.export(request, path);
        },
        exportRequest(format),
      );
      expect(count).toBe(300);
    }
    // A folder that is not there: the host cannot open the file.
    chosen.path = join(dir, `gone-${PATH}`, `${FILE}.json`);
    await expect(
      call(
        'export:start',
        (request) => exporter.export(request, chosen.path ?? ''),
        exportRequest('json'),
      ),
    ).rejects.toThrow();
    expect(filesIn(dir)).toEqual([`${FILE}.bson`, `${FILE}.csv`, `${FILE}.json`]);
    await expectNoLeaks(recorder);
  });
});

describe('dumps and restores', () => {
  const dumpRequest = (form: 'archive' | 'directory') => ({
    connectionId: CONNECTION_ID,
    database: SOURCE,
    collection: null,
    form,
    gzip: true,
  });

  async function restoreFrom(
    recorder: Recorded,
    path: string,
    form: 'archive' | 'directory',
    replace: boolean,
  ) {
    const { restores, chosen, call, ended } = recorder;
    chosen.path = path;
    const { source } = await call('restore:choose', (request) => restores.choose(request), {
      form,
    });
    if (!source) throw new Error('nothing chosen');
    const preview = await call('restore:preview', (request) => restores.preview(request), {
      sourceId: source.sourceId,
      connectionId: CONNECTION_ID,
      sourceDatabase: null,
      database: TARGET,
      collection: null,
      mode: 'skip',
      replace,
      bypassValidation: false,
    });
    const { job } = await call('restore:run', (request) => restores.run(request), {
      previewId: preview.previewId,
      confirmation: preview.needsConfirmation ? preview.confirmationName : null,
      removeLeftovers: false,
    });
    return ended(job);
  }

  it('in both forms, back into a database that refuses some documents, log none of it', async () => {
    const recorder = recorded();
    await seedSource();
    await strictTarget();
    const { dumps, chosen, call, ended } = recorder;
    const archive = join(dir, `${FILE}.archive.gz`);
    const folder = join(dir, `${FILE}-folder`);
    chosen.path = archive;
    await ended(
      (await call('dump:start', (request) => dumps.start(request), dumpRequest('archive'))).job,
    );
    chosen.path = folder;
    await ended(
      (await call('dump:start', (request) => dumps.start(request), dumpRequest('directory'))).job,
    );

    const added = await restoreFrom(recorder, archive, 'archive', false);
    expect(added).toMatchObject({ skipped: 1 });
    const replaced = await restoreFrom(recorder, join(folder, SOURCE), 'directory', true);
    expect(replaced).toMatchObject({ written: 300, errorCode: null });
    await expectNoLeaks(recorder);
  });

  it('that fail, or are stopped, log none of it and leave no files behind', async () => {
    const recorder = recorded();
    const db = await seedSource();
    // Enough that a dump is still writing when it is stopped.
    const big = db.collection<{ _id: number }>(`big_${NAME}`);
    for (let start = 0; start < 100_000; start += 10_000) {
      await big.insertMany(
        Array.from({ length: 10_000 }, (_, at) => ({ _id: start + at, [FIELD]: VALUE.repeat(20) })),
      );
    }
    const { dumps, jobs, chosen, call, ended } = recorder;
    const archive = join(dir, `${FILE}.archive`);
    chosen.path = archive;
    const dumped = await call('dump:start', (request) => dumps.start(request), {
      ...dumpRequest('archive'),
      gzip: false,
    });
    await ended(dumped.job);

    // A byte changed in the middle of the documents: the checksum refuses it.
    const bytes = readFileSync(archive);
    const at = Math.floor(bytes.length / 2);
    bytes[at] = (bytes[at] ?? 0) ^ 0xff;
    const corrupt = join(dir, `${FILE}-corrupt.archive`);
    writeFileSync(corrupt, bytes);
    const failed = await restoreFrom(recorder, corrupt, 'archive', true);
    expect(failed.errorCode).not.toBeNull();

    // A dump stopped part way, once it is writing, keeps no file.
    chosen.path = join(dir, `${FILE}-stopped.archive`);
    const stopping = await call(
      'dump:start',
      (request) => dumps.start(request),
      dumpRequest('archive'),
    );
    const stopped = stopping.job;
    if (!stopped) throw new Error('no job');
    await vi.waitFor(() => expect(jobs.result(stopped.jobId).job.documents).toBeGreaterThan(0), {
      timeout: 10_000,
      interval: 5,
    });
    jobs.cancel(stopped.jobId);
    await ended(stopped);
    expect(jobs.result(stopped.jobId).job.state).toBe('cancelled');

    // A dump chosen and then gone is refused by its code alone.
    rmSync(corrupt);
    chosen.path = corrupt;
    await expect(
      call('restore:choose', (request) => recorder.restores.choose(request), { form: 'archive' }),
    ).rejects.toThrow();

    expect(filesIn(dir)).toEqual([`${FILE}.archive`]);
    await expectNoLeaks(recorder);
  });
});

describe('GridFS', () => {
  it('uploads, previews, downloads and deletes, logging none of the file, its name or its path', async () => {
    const recorder = recorded();
    const { gridfs, writes, call, ended, chosen } = recorder;
    const bucket = `b_${NAME}`;
    const target = { connectionId: CONNECTION_ID, database: SOURCE, bucket };
    const source = join(dir, `${FILE}.txt`);
    // Several chunks of text holding the value.
    writeFileSync(source, `${VALUE} `.repeat(100_000));
    chosen.path = source;
    const picked = await call('gridfs:choose-file', () => gridfs.chooseFile(), {});
    if (!picked.source) throw new Error('no source');
    const uploaded = await call('gridfs:upload', (request) => gridfs.upload(request), {
      ...target,
      sourceId: picked.source.sourceId,
      filename: `${FILE}-stored`,
      metadata: `{ note: "${VALUE}" }`,
    });
    expect((await ended(uploaded.job)).errorCode).toBeNull();
    const [file] = await client.db(SOURCE).collection(`${bucket}.files`).find().toArray();
    const fileId = BSON.EJSON.stringify(file?._id, { relaxed: false });

    await call('gridfs:preview', (request) => gridfs.preview(request), { ...target, fileId });
    chosen.path = join(dir, `${FILE}-saved.txt`);
    const saved = await call('gridfs:download', (request) => gridfs.download(request), {
      ...target,
      fileId,
    });
    expect((await ended(saved.job)).errorCode).toBeNull();
    expect(readFileSync(join(dir, `${FILE}-saved.txt`)).equals(readFileSync(source))).toBe(true);

    // A damaged file fails, and leaves nothing behind.
    await client.db(SOURCE).collection(`${bucket}.chunks`).deleteOne({ n: 1 });
    chosen.path = join(dir, `${FILE}-broken.txt`);
    const broken = await call('gridfs:download', (request) => gridfs.download(request), {
      ...target,
      fileId,
    });
    expect((await ended(broken.job)).errorCode).toBe('INVALID_RESPONSE');

    await call('edit:gridfs-delete', (request) => writes.gridfsDelete(request), {
      ...target,
      fileIds: [fileId],
    });
    expect(filesIn(dir)).toEqual([`${FILE}-saved.txt`, `${FILE}.txt`].sort());
    await expectNoLeaks(recorder);
  });
});

describe('a handler that fails unexpectedly', () => {
  it('logs what kind of error it was, never its words', async () => {
    const recorder = recorded();
    const failure = Object.assign(
      new Error(`ENOENT: no such file or directory, open '${dir}/${FILE}' ${VALUE} ${SERVER}`),
      { code: 'ENOENT' },
    );
    await expect(recorder.call('jobs:list', () => Promise.reject(failure), {})).rejects.toThrow(
      'Something went wrong',
    );
    const logged = recorder.places()['logs'];
    expect(logged).toContain('ipc.handler_failed');
    expect(logged).toContain('ENOENT');
    await expectNoLeaks(recorder);
  });
});
