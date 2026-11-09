// SPDX-License-Identifier: GPL-3.0-or-later

import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BSON, Binary, GridFSBucket, MongoClient, ObjectId, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeGridfsPiece, encodeGridfsPiece, GRIDFS_CHUNK_SIZE } from '@burrowly/core';
import type { JobInfo, JobReport } from '@burrowly/shared';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { WriteService, type WriteServiceOptions } from '../edit/write-service';
import { startMongod } from '../test-mongod';
import { GridfsService } from './gridfs-service';
import { JobRunner } from './job-runner';
import { forkTestDataHost } from './test-data-host';

/*
 * GridFS against a real mongod, with the data host's real tasks: uploads and
 * downloads byte for byte (also of files the driver's own GridFS wrote), no
 * partial file left on the server or on disk after Stop or a failure, damaged
 * files refused, read-only connections, previews, and deletes.
 * `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-00000000000d';

let server: MongoMemoryServer;
let client: MongoClient;
let dir: string;

beforeAll(async () => {
  server = await startMongod();
  client = new MongoClient(server.getUri());
  await client.connect();
}, 180_000);

afterAll(async () => {
  await client?.close();
  await server?.stop();
});

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'burrowly-gridfs-'));
  await client.db('gf').dropDatabase();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function services(
  options: { readOnly?: () => boolean; save?: string | null; choose?: string } = {},
) {
  const logger = makeLogger();
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  const profiles = {
    profile: vi.fn(() => Promise.resolve({ readOnly: options.readOnly?.() ?? false })),
  } as unknown as WriteServiceOptions['profiles'];
  const writes = new WriteService({ profiles, operations, logger });
  const finished = new Map<string, () => void>();
  const jobs = new JobRunner({
    logger,
    send: (job) => {
      if (job.finishedAt !== null) queueMicrotask(() => finished.get(job.jobId)?.());
    },
  });
  const gridfs = new GridfsService({
    operations,
    writes,
    jobs,
    fork: () => forkTestDataHost(),
    logger,
    chooseFile: () => Promise.resolve(options.choose ?? null),
    chooseTarget: () =>
      Promise.resolve(options.save === undefined ? join(dir, 'saved.bin') : options.save),
  });
  const ended = async (job: JobInfo | null): Promise<{ job: JobInfo; report: JobReport }> => {
    if (!job) throw new Error('no job');
    await new Promise<void>((resolve) => {
      if (jobs.result(job.jobId).report) resolve();
      else finished.set(job.jobId, resolve);
    });
    const { job: info, report } = jobs.result(job.jobId);
    if (!report) throw new Error('no report');
    return { job: info, report };
  };
  return { gridfs, writes, jobs, ended, logger };
}

const bucket = { connectionId: CONNECTION_ID, database: 'gf', bucket: 'fs' };
const files = () => client.db('gf').collection('fs.files');
const chunks = () => client.db('gf').collection('fs.chunks');

function localFile(bytes: Uint8Array, name = 'photo.bin'): string {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
}

async function uploadFile(bytes: Uint8Array, filename = 'photo.bin', metadata?: string) {
  const path = localFile(bytes);
  const { gridfs, ended } = services({ choose: path });
  const { source } = await gridfs.chooseFile();
  if (!source) throw new Error('no source');
  const { job } = await gridfs.upload({
    ...bucket,
    sourceId: source.sourceId,
    filename,
    ...(metadata !== undefined && { metadata }),
  });
  return ended(job);
}

describe('GridFS pieces through the driver', () => {
  it('are BSON the driver reads, and the driver’s own encoding of one reads too', () => {
    const data = new Uint8Array([0, 1, 2, 250, 255]);
    const parsed = BSON.deserialize(encodeGridfsPiece(7, data)) as { n: number; data: Binary };
    expect(parsed.n).toBe(7);
    expect([...parsed.data.buffer]).toEqual([...data]);
    const read = decodeGridfsPiece(BSON.serialize({ n: 7, data: new Binary(data) }));
    expect(read.n).toBe(7);
    expect([...read.data]).toEqual([...data]);
  });
});

describe('upload', () => {
  it('writes the chunks in order, then the file document, and the spec’s indexes', async () => {
    const bytes = randomBytes(GRIDFS_CHUNK_SIZE * 2 + 1234);
    const { report } = await uploadFile(bytes, 'photo.bin', '{ owner: "ann" }');
    expect(report).toMatchObject({ errorCode: null, written: 1 });
    const [file] = await files().find().toArray();
    expect(file).toMatchObject({
      length: bytes.length,
      chunkSize: GRIDFS_CHUNK_SIZE,
      filename: 'photo.bin',
      metadata: { owner: 'ann' },
    });
    expect(file?.['uploadDate']).toBeInstanceOf(Date);
    const stored = await chunks().find({ files_id: file?._id }).sort({ n: 1 }).toArray();
    expect(stored.map((chunk) => chunk['n'] as number)).toEqual([0, 1, 2]);
    const joined = Buffer.concat(stored.map((chunk) => (chunk['data'] as Binary).buffer));
    expect(joined.equals(bytes)).toBe(true);
    const names = async (name: string) =>
      ((await client.db('gf').collection(name).listIndexes().toArray()) as Document[]).map(
        (index) => String(index['name']),
      );
    expect(await names('fs.chunks')).toContain('files_id_1_n_1');
    expect(await names('fs.files')).toContain('filename_1_uploadDate_1');
    // The driver's own GridFS reads what Burrowly wrote.
    const read = await new GridFSBucket(client.db('gf'))
      .openDownloadStream(file?._id as ObjectId)
      .toArray();
    expect(Buffer.concat(read).equals(bytes)).toBe(true);
  });

  it('uploads an empty file as a document without chunks', async () => {
    const { report } = await uploadFile(new Uint8Array(), 'empty.txt');
    expect(report.errorCode).toBeNull();
    expect(await files().findOne()).toMatchObject({ length: 0, filename: 'empty.txt' });
    expect(await chunks().countDocuments()).toBe(0);
  });

  it('leaves nothing in the bucket when stopped, and refuses a changed file', async () => {
    const path = localFile(randomBytes(GRIDFS_CHUNK_SIZE * 40));
    const { gridfs, jobs, ended } = services({ choose: path });
    const { source } = await gridfs.chooseFile();
    if (!source) throw new Error('no source');
    const { job } = await gridfs.upload({ ...bucket, sourceId: source.sourceId, filename: 'big' });
    if (!job) throw new Error('no job');
    jobs.cancel(job.jobId);
    const { report, job: info } = await ended(job);
    expect(info.state).toBe('cancelled');
    expect(report.errorCode).toBe('CANCELLED');
    expect(await files().countDocuments()).toBe(0);
    expect(await chunks().countDocuments()).toBe(0);

    writeFileSync(path, randomBytes(10));
    await expect(
      gridfs.upload({ ...bucket, sourceId: source.sourceId, filename: 'big' }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('is refused on read-only connections before anything is written, and stops when read-only turns on', async () => {
    const path = localFile(randomBytes(GRIDFS_CHUNK_SIZE * 40));
    let readOnly = true;
    const { gridfs } = services({ choose: path, readOnly: () => readOnly });
    const { source } = await gridfs.chooseFile();
    if (!source) throw new Error('no source');
    await expect(
      gridfs.upload({ ...bucket, sourceId: source.sourceId, filename: 'x' }),
    ).rejects.toMatchObject({ code: 'READ_ONLY' });
    expect(await client.db('gf').listCollections().toArray()).toEqual([]);

    // Writable to start and for its first batch of chunks, read-only by its second:
    // the chunks already written are taken back.
    let calls = 0;
    readOnly = false;
    const turning = services({
      choose: path,
      readOnly: () => {
        calls += 1;
        return calls > 2;
      },
    });
    const chosen = await turning.gridfs.chooseFile();
    if (!chosen.source) throw new Error('no source');
    const { job } = await turning.gridfs.upload({
      ...bucket,
      sourceId: chosen.source.sourceId,
      filename: 'x',
    });
    const { report } = await turning.ended(job);
    expect(report.errorCode).toBe('READ_ONLY');
    expect(await files().countDocuments()).toBe(0);
    expect(await chunks().countDocuments()).toBe(0);
  });
});

describe('download', () => {
  async function stored(bytes: Uint8Array, chunkSizeBytes = 1000) {
    const gridfsBucket = new GridFSBucket(client.db('gf'), { chunkSizeBytes });
    const upload = gridfsBucket.openUploadStream('report.pdf');
    upload.end(Buffer.from(bytes));
    await new Promise((resolve) => upload.once('finish', resolve));
    return upload.id;
  }

  it('saves a file the driver wrote, byte for byte, leaving no partial file', async () => {
    const bytes = randomBytes(10_500);
    const id = await stored(bytes);
    const { gridfs, ended } = services();
    const { job } = await gridfs.download({
      ...bucket,
      fileId: BSON.EJSON.stringify(id, { relaxed: false }),
    });
    const { report } = await ended(job);
    expect(report.errorCode).toBeNull();
    expect(readFileSync(join(dir, 'saved.bin')).equals(bytes)).toBe(true);
    expect(readdirSync(dir)).toEqual(['saved.bin']);
  });

  it('starts no job when the Save dialog is closed', async () => {
    const id = await stored(randomBytes(10));
    const { gridfs } = services({ save: null });
    expect(
      await gridfs.download({ ...bucket, fileId: BSON.EJSON.stringify(id, { relaxed: false }) }),
    ).toEqual({ job: null });
  });

  it('refuses a damaged file and saves nothing: a missing chunk, a short one, a wrong length', async () => {
    const bytes = randomBytes(3_000);
    const fileId = BSON.EJSON.stringify(await stored(bytes), { relaxed: false });
    const run = async () => {
      const { gridfs, ended } = services();
      const { report } = await ended((await gridfs.download({ ...bucket, fileId })).job);
      return report;
    };
    await chunks().deleteOne({ n: 1 });
    expect((await run()).errorCode).toBe('INVALID_RESPONSE');
    expect(readdirSync(dir)).toEqual([]);

    await client.db('gf').dropDatabase();
    const other = BSON.EJSON.stringify(await stored(bytes), { relaxed: false });
    await chunks().updateOne({ n: 0 }, { $set: { data: new Binary(Buffer.from('short')) } });
    const { gridfs, ended } = services();
    const { report } = await ended((await gridfs.download({ ...bucket, fileId: other })).job);
    expect(report.errorCode).toBe('INVALID_RESPONSE');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('refuses chunks out of place even when their total length is right', async () => {
    const fileId = BSON.EJSON.stringify(await stored(randomBytes(3_000)), { relaxed: false });
    // Chunk 2 renumbered as a second chunk 1: three full chunks, in the wrong order.
    // A bucket damaged so has lost its unique index too.
    await chunks().dropIndex('files_id_1_n_1');
    await chunks().updateOne({ n: 2 }, { $set: { n: 1 } });
    const { gridfs, ended } = services();
    const { report } = await ended((await gridfs.download({ ...bucket, fileId })).job);
    expect(report.errorCode).toBe('INVALID_RESPONSE');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('leaves a file already at the place chosen as it was when saving fails', async () => {
    const fileId = BSON.EJSON.stringify(await stored(randomBytes(3_000)), { relaxed: false });
    await chunks().deleteOne({ n: 2 });
    writeFileSync(join(dir, 'saved.bin'), 'what was there');
    const { gridfs, ended } = services();
    const { report } = await ended((await gridfs.download({ ...bucket, fileId })).job);
    expect(report.errorCode).toBe('INVALID_RESPONSE');
    expect(readdirSync(dir)).toEqual(['saved.bin']);
    expect(readFileSync(join(dir, 'saved.bin'), 'utf8')).toBe('what was there');
  });

  it('refuses a file document whose length cannot be trusted, and one that does not exist', async () => {
    const id = new ObjectId();
    await files().insertOne({ _id: id, length: -5, chunkSize: 1000, filename: 'bad' });
    const { gridfs } = services();
    await expect(
      gridfs.download({ ...bucket, fileId: BSON.EJSON.stringify(id, { relaxed: false }) }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(
      gridfs.download({
        ...bucket,
        fileId: BSON.EJSON.stringify(new ObjectId(), { relaxed: false }),
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('preview', () => {
  const put = async (bytes: Uint8Array, name = 'f') => {
    const gridfsBucket = new GridFSBucket(client.db('gf'), { chunkSizeBytes: 64 * 1024 });
    const upload = gridfsBucket.openUploadStream(name);
    upload.end(Buffer.from(bytes));
    await new Promise((resolve) => upload.once('finish', resolve));
    return BSON.EJSON.stringify(upload.id, { relaxed: false });
  };

  it('shows text, cut at 256 KiB, and an image as a data URL, never SVG', async () => {
    const { gridfs } = services();
    const text = await put(Buffer.from('héllo\nworld'));
    expect(await gridfs.preview({ ...bucket, fileId: text })).toEqual({
      kind: 'text',
      text: 'héllo\nworld',
      cut: false,
    });
    const long = await put(Buffer.from('é'.repeat(200_000)));
    const shown = await gridfs.preview({ ...bucket, fileId: long });
    expect(shown).toMatchObject({ kind: 'text', cut: true });
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      randomBytes(100),
    ]);
    const image = await gridfs.preview({ ...bucket, fileId: await put(png) });
    expect(image).toEqual({
      kind: 'image',
      mime: 'image/png',
      dataUrl: `data:image/png;base64,${png.toString('base64')}`,
    });
    const svg = await put(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'));
    expect((await gridfs.preview({ ...bucket, fileId: svg })).kind).toBe('text');
    const binary = await put(Buffer.from([0, 1, 2, 3, 0xff, 0xfe]));
    expect(await gridfs.preview({ ...bucket, fileId: binary })).toEqual({
      kind: 'none',
      reason: 'binary',
    });
  });
});

describe('delete', () => {
  it('deletes each file’s document then its chunks; several need the bucket’s name', async () => {
    await uploadFile(randomBytes(GRIDFS_CHUNK_SIZE + 5), 'one');
    await uploadFile(randomBytes(10), 'two');
    const ids = (await files().find().toArray()).map((file: Document) =>
      BSON.EJSON.stringify(file['_id'], { relaxed: false }),
    );
    const { writes } = services();
    await expect(writes.gridfsDelete({ ...bucket, fileIds: ids })).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    expect(await files().countDocuments()).toBe(2);
    expect(await writes.gridfsDelete({ ...bucket, fileIds: ids, confirmation: 'fs' })).toEqual({
      files: 2,
      chunks: 3,
    });
    expect(await files().countDocuments()).toBe(0);
    expect(await chunks().countDocuments()).toBe(0);
  });

  it('refuses read-only connections, and a file that is gone, deleting nothing', async () => {
    await uploadFile(randomBytes(10), 'kept');
    const [kept] = await files().find().toArray();
    const id = BSON.EJSON.stringify(kept?._id, { relaxed: false });
    await expect(
      services({ readOnly: () => true }).writes.gridfsDelete({ ...bucket, fileIds: [id] }),
    ).rejects.toMatchObject({ code: 'READ_ONLY' });
    const gone = BSON.EJSON.stringify(new ObjectId(), { relaxed: false });
    await expect(
      services().writes.gridfsDelete({ ...bucket, fileIds: [id, gone], confirmation: 'fs' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await files().countDocuments()).toBe(1);
  });
});

describe('logging', () => {
  it('logs counts, never names, paths or bytes', async () => {
    const path = localFile(Buffer.from('secret-content-77'), 'secret-name.txt');
    const { gridfs, ended, logger } = services({ choose: path });
    const { source } = await gridfs.chooseFile();
    if (!source) throw new Error('no source');
    await ended(
      (await gridfs.upload({ ...bucket, sourceId: source.sourceId, filename: 'stored-name-88' }))
        .job,
    );
    const logged = JSON.stringify(
      [logger.debug, logger.info, logger.warn, logger.error].flatMap(
        (method) => vi.mocked(method).mock.calls,
      ),
    );
    expect(logged).toContain('gridfs.uploaded');
    for (const hidden of [
      'secret-content-77',
      'secret-name',
      'stored-name-88',
      dir,
      randomUUID().slice(0, 0) || 'fs.chunks',
    ]) {
      expect(logged).not.toContain(hidden);
    }
  });
});
