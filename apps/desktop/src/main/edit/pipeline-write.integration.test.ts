// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { MongoClient, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { startMongod } from '../test-mongod';
import { WriteService, type WriteServiceOptions } from './write-service';

/*
 * Pipelines that write ($out, $merge) against a real mongod: the preview
 * of where they write, confirmation by name when $out replaces a
 * collection, single use, read-only connections (nothing sent), the time
 * limit and cancellation that stops the server operation, and what each
 * says about a partial write. `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000007';
/** A stage that takes about 1 ms per document, so a run lasts long enough to stop. */
const SLOW =
  '{ $match: { $expr: { $function: { body: "function () { sleep(1); return true; }", args: [], lang: "js" } } } }';

let server: MongoMemoryServer;
let client: MongoClient;
const sent: { name: string; command: Document }[] = [];

beforeAll(async () => {
  server = await startMongod();
  client = new MongoClient(server.getUri(), { monitorCommands: true });
  client.on('commandStarted', (event) =>
    sent.push({ name: event.commandName, command: event.command }),
  );
  await client.connect();
}, 180_000);

afterAll(async () => {
  await client.close();
  await server.stop();
});

const db = () => client.db('pw');
/** A collection whose documents have number or string `_id`s. */
const coll = (name: string) => db().collection<{ _id: number | string } & Document>(name);
const names = async () =>
  (await db().listCollections({}, { nameOnly: true }).toArray()).map((entry) => entry.name).sort();

beforeEach(async () => {
  await db().dropDatabase();
  await coll('orders').insertMany(
    Array.from({ length: 20 }, (_, i) => ({ _id: i, n: i, odd: i % 2 === 1 })),
  );
  await coll('summary').insertMany([{ _id: 'old', n: -1 }]);
  sent.length = 0;
});

function writes(options: Partial<WriteServiceOptions> & { readOnly?: () => boolean } = {}) {
  const logger = makeLogger();
  const profiles = {
    profile: vi.fn(() => Promise.resolve({ readOnly: options.readOnly?.() ?? false })),
  } as unknown as WriteServiceOptions['profiles'];
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  return { service: new WriteService({ profiles, operations, logger, ...options }), logger };
}

const preview = (service: WriteService, pipeline: string) =>
  service.pipelinePreview({
    connectionId: CONNECTION_ID,
    database: 'pw',
    collection: 'orders',
    pipeline,
  });

const run = (service: WriteService, previewId: string, confirmation?: string) =>
  service.pipelineRun({
    previewId,
    requestId: randomUUID(),
    ...(confirmation !== undefined && { confirmation }),
  });

const previewScript = (service: WriteService, script: string) =>
  service.pipelinePreview({
    connectionId: CONNECTION_ID,
    database: 'pw',
    // The tab's collection; the statement names its own.
    collection: 'summary',
    pipeline: '[]',
    script,
  });

describe('Script-mode aggregates that write', () => {
  it('previews and runs the statement’s pipeline, on the collection it names, with its options', async () => {
    const { service } = writes();
    const shown = await previewScript(
      service,
      'db.orders.aggregate([{ $match: { n: { $lt: 5 } } }, { $out: "firsts" }], { collation: { locale: "en" }, comment: "theirs", maxTimeMS: 60000 })',
    );
    expect(shown).toMatchObject({ operator: '$out', output: 5, replaces: false });
    await run(service, shown.previewId);
    expect(await coll('firsts').countDocuments()).toBe(5);
    const written = sent.find(
      (command) => command.name === 'aggregate' && JSON.stringify(command.command).includes('$out'),
    )?.command;
    expect(written).toMatchObject({
      aggregate: 'orders',
      collation: { locale: 'en' },
      maxTimeMS: 60000,
    });
    // Stop finds the run by the write path's own comment, never the statement's.
    expect(String(written?.['comment'])).toMatch(/^burrowly-pipeline:/);
  });

  it('refuses read-only connections before anything is sent', async () => {
    await expect(
      previewScript(
        writes({ readOnly: () => true }).service,
        'db.orders.aggregate([{ $out: "x" }])',
      ),
    ).rejects.toMatchObject({ code: 'READ_ONLY' });
    await expect(
      previewScript(
        writes({ readOnly: () => true }).service,
        'db.aggregate([{ $documents: [{ a: 1 }] }, { $out: "x" }])',
      ),
    ).rejects.toMatchObject({ code: 'READ_ONLY' });
    expect(sent).toEqual([]);
  });

  it('runs a db.aggregate that writes on the database itself', async () => {
    const { service } = writes();
    const shown = await previewScript(
      service,
      'db.aggregate([{ $documents: [{ a: 1 }, { a: 2 }, { a: 3 }] }, { $out: "made" }])',
    );
    expect(shown).toMatchObject({
      operator: '$out',
      target: { database: 'pw', collection: 'made' },
      targetExists: false,
      output: 3,
    });
    await run(service, shown.previewId);
    expect(await coll('made').countDocuments()).toBe(3);
    const written = sent.find(
      (command) => command.name === 'aggregate' && JSON.stringify(command.command).includes('$out'),
    )?.command;
    expect(written?.['aggregate']).toBe(1);
  });
});

describe('pipelines that write, against mongod', () => {
  it('previews a new collection, writes it, and reports its size', async () => {
    const { service, logger } = writes();
    const shown = await preview(service, '[ { $match: { odd: true } }, { $out: "odds" } ]');
    expect(shown).toMatchObject({
      operator: '$out',
      target: { database: 'pw', collection: 'odds' },
      targetExists: false,
      targetCount: null,
      output: 10,
      replaces: false,
    });
    expect(await names()).toEqual(['orders', 'summary']);
    expect(await run(service, shown.previewId)).toEqual({
      target: { database: 'pw', collection: 'odds' },
      targetCount: 10,
    });
    expect(await db().collection('odds').countDocuments()).toBe(10);
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).toContain('pipeline_done');
  });

  it('needs the name to replace a collection with $out', async () => {
    const { service } = writes();
    const pipeline = '[ { $match: { n: { $lt: 3 } } }, { $out: "summary" } ]';
    const shown = await preview(service, pipeline);
    expect(shown).toMatchObject({ targetExists: true, targetCount: 1, output: 3, replaces: true });
    await expect(run(service, shown.previewId)).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
      message: expect.stringContaining('Type the collection name, summary') as string,
    });
    await expect(run(service, shown.previewId, 'Summary')).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    expect(await db().collection('summary').countDocuments()).toBe(1);
    await run(service, shown.previewId, 'summary');
    expect(await db().collection('summary').countDocuments()).toBe(3);
  });

  it('merges into a collection, in another database too, without a typed name', async () => {
    const { service } = writes();
    const shown = await preview(
      service,
      '[ { $match: { n: { $lt: 2 } } }, { $merge: { into: { db: "pw2", coll: "merged" } } } ]',
    );
    expect(shown).toMatchObject({ operator: '$merge', replaces: false, output: 2 });
    expect(await run(service, shown.previewId)).toMatchObject({
      target: { database: 'pw2', collection: 'merged' },
    });
    expect(await client.db('pw2').collection('merged').countDocuments()).toBe(2);
    await client.db('pw2').dropDatabase();
  });

  it('runs a preview once, and not after it expired', async () => {
    let now = 1_000_000;
    const { service } = writes({ now: () => now });
    const once = await preview(service, '[ { $out: "copy" } ]');
    await run(service, once.previewId);
    await expect(run(service, once.previewId)).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
      message: expect.stringContaining('expired') as string,
    });
    const late = await preview(service, '[ { $out: "late" } ]');
    now += 5 * 60_000;
    await expect(run(service, late.previewId)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(await names()).not.toContain('late');
  });

  it("shows the server's refusal of a stage, before and while running", async () => {
    const { service } = writes();
    await expect(preview(service, '[ { $matchh: {} }, { $out: "x" } ]')).rejects.toMatchObject({
      code: 'INVALID_QUERY',
      message: expect.stringContaining('$matchh') as string,
    });
    // $out to a view is refused when it runs.
    await db().createCollection('aview', { viewOn: 'orders', pipeline: [] });
    const shown = await preview(service, '[ { $out: "aview" } ]');
    await expect(run(service, shown.previewId, 'aview')).rejects.toMatchObject({
      message: expect.any(String) as string,
    });
  });

  it('sends nothing on a read-only connection, even with a preview made before', async () => {
    let readOnly = false;
    const { service } = writes({ readOnly: () => readOnly });
    const shown = await preview(service, '[ { $out: "copy" } ]');
    readOnly = true;
    sent.length = 0;
    await expect(preview(service, '[ { $out: "copy" } ]')).rejects.toMatchObject({
      code: 'READ_ONLY',
    });
    await expect(run(service, shown.previewId)).rejects.toMatchObject({ code: 'READ_ONLY' });
    expect(sent).toEqual([]);
    expect(await names()).toEqual(['orders', 'summary']);
  });

  it('stops $merge on the server when cancelled; what it wrote stays', async () => {
    await coll('orders').insertMany(
      Array.from({ length: 3000 }, (_, i) => ({ _id: 100 + i, n: 0 })),
    );
    const { service } = writes();
    const shown = await preview(service, `[ ${SLOW}, { $merge: "merged" } ]`);
    const requestId = randomUUID();
    const running = service.pipelineRun({ previewId: shown.previewId, requestId });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(service.cancel(requestId)).resolves.toEqual({ cancelled: true });
    await expect(running).rejects.toMatchObject({
      code: 'CANCELLED',
      message: expect.stringContaining('before then stay there') as string,
    });
    const ops = await client
      .db('admin')
      .aggregate([
        { $currentOp: {} },
        { $match: { 'command.comment': `burrowly-pipeline:${requestId}` } },
      ])
      .toArray();
    expect(ops).toEqual([]);
  });

  it('leaves the target of $out as it was when stopped at the time limit', async () => {
    await coll('orders').insertMany(
      Array.from({ length: 2000 }, (_, i) => ({ _id: 100 + i, n: 0 })),
    );
    const { service } = writes({ bulkMaxTimeMs: 200 });
    const shown = await preview(service, `[ ${SLOW}, { $out: "summary" } ]`);
    await expect(run(service, shown.previewId, 'summary')).rejects.toMatchObject({
      code: 'TIMEOUT',
      message: expect.stringContaining('so it was not changed') as string,
    });
    expect(await db().collection('summary').find().toArray()).toEqual([{ _id: 'old', n: -1 }]);
  });

  it('sends the run with disk use, its time limit and the tag that finds it', async () => {
    const { service } = writes();
    const shown = await preview(service, '[ { $out: "copy" } ]');
    sent.length = 0;
    const requestId = randomUUID();
    await service.pipelineRun({ previewId: shown.previewId, requestId });
    const command = sent.find((event) => event.name === 'aggregate')?.command;
    expect(command).toMatchObject({
      allowDiskUse: true,
      maxTimeMS: 5 * 60_000,
      comment: `burrowly-pipeline:${requestId}`,
    });
  });

  it('never logs the pipeline, its values or the target', async () => {
    const { service, logger } = writes();
    const shown = await preview(
      service,
      '[ { $match: { n: 424242 } }, { $out: "secret_target" } ]',
    );
    await run(service, shown.previewId);
    const logged = JSON.stringify(
      [logger.debug, logger.info, logger.warn, logger.error].flatMap(
        (method) => vi.mocked(method).mock.calls,
      ),
    );
    expect(logged).not.toContain('424242');
    expect(logged).not.toContain('secret_target');
  });
});
