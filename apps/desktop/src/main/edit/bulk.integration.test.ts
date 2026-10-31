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
 * Bulk updates and deletes against a real mongod: previews, confirmation by
 * name, single use and expiry, counts reported, pipelines, cancellation that
 * stops the server operation, time limits, and read-only connections.
 * `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000001';
const WRITE_COMMANDS = new Set(['insert', 'update', 'delete', 'findAndModify', 'bulkWrite']);
/** A filter that takes about 1 ms per document, so a bulk change runs long enough to stop. */
const SLOW = '{ $where: "sleep(1) || true" }';

let server: MongoMemoryServer;
let client: MongoClient;
const sent: string[] = [];

beforeAll(async () => {
  server = await startMongod();
  client = new MongoClient(server.getUri(), { monitorCommands: true });
  client.on('commandStarted', (event) => sent.push(event.commandName));
  await client.connect();
}, 180_000);

afterAll(async () => {
  await client.close();
  await server.stop();
});

const docs = () => client.db('bulk').collection<{ _id: number } & Document>('docs');

beforeEach(async () => {
  await docs().deleteMany({});
  await docs().insertMany(
    Array.from({ length: 20 }, (_, i) => ({ _id: i, n: i, group: i % 2 ? 'odd' : 'even' })),
  );
  sent.length = 0;
});

function writes(options: Partial<WriteServiceOptions> & { readOnly?: boolean } = {}) {
  const logger = makeLogger();
  const profiles = {
    profile: vi.fn(() => Promise.resolve({ readOnly: options.readOnly ?? false })),
  } as unknown as WriteServiceOptions['profiles'];
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  return { service: new WriteService({ profiles, operations, logger, ...options }), logger };
}

const preview = (service: WriteService, filter: string, update?: string) =>
  service.bulkPreview({
    connectionId: CONNECTION_ID,
    database: 'bulk',
    collection: 'docs',
    kind: update === undefined ? 'delete' : 'update',
    filter,
    ...(update !== undefined && { update }),
  });

const run = (service: WriteService, previewId: string, confirmation?: string) =>
  service.bulkRun({
    previewId,
    requestId: randomUUID(),
    ...(confirmation !== undefined && { confirmation }),
  });

describe('bulk changes against mongod', () => {
  it('previews what an update touches, then reports what it changed', async () => {
    const { service, logger } = writes();
    const shown = await preview(service, '{ group: "odd" }', '{ $inc: { n: 100 } }');
    expect(shown).toMatchObject({ matched: 10, total: 20, wholeCollection: false });
    expect(shown.samples).toHaveLength(5);
    expect(JSON.parse(shown.samples[0]!)).toMatchObject({ group: 'odd' });
    // The preview changed nothing.
    expect(sent.filter((name) => WRITE_COMMANDS.has(name))).toEqual([]);
    await expect(run(service, shown.previewId)).resolves.toEqual({ matched: 10, changed: 10 });
    expect(await docs().countDocuments({ n: { $gte: 100 } })).toBe(10);
    // Logs carry counts only.
    expect(logger.info).toHaveBeenCalledWith('edit.bulk_done', {
      kind: 'update',
      matched: 10,
      changed: 10,
    });
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain('odd');
  });

  it('reports matched and modified apart, and runs pipelines', async () => {
    const { service } = writes();
    const same = await preview(service, '{ group: "even" }', '{ $set: { group: "even" } }');
    await expect(run(service, same.previewId)).resolves.toEqual({ matched: 10, changed: 0 });
    const piped = await preview(
      service,
      '{ n: { $lt: 3 } }',
      '[{ $set: { twice: { $multiply: ["$n", 2] } } }]',
    );
    await run(service, piped.previewId);
    expect(await docs().findOne({ _id: 2 })).toMatchObject({ twice: 4 });
  });

  it('deletes what the filter matches', async () => {
    const { service } = writes();
    const shown = await preview(service, '{ n: { $gte: 15 } }');
    expect(shown).toMatchObject({ matched: 5, wholeCollection: false });
    await expect(run(service, shown.previewId)).resolves.toEqual({ matched: 5, changed: 5 });
    expect(await docs().countDocuments()).toBe(15);
  });

  it('needs the collection name to change every document', async () => {
    const { service } = writes();
    for (const filter of ['', '{ n: { $gte: 0 } }']) {
      const shown = await preview(service, filter);
      expect(shown.wholeCollection).toBe(true);
      await expect(run(service, shown.previewId)).rejects.toMatchObject({
        code: 'INVALID_REQUEST',
        message: expect.stringContaining('Type the collection name, docs') as string,
      });
      await expect(run(service, shown.previewId, 'Docs')).rejects.toMatchObject({
        code: 'INVALID_REQUEST',
      });
      expect(await docs().countDocuments()).toBe(20);
    }
    const shown = await preview(service, '');
    await expect(run(service, shown.previewId, 'docs')).resolves.toEqual({
      matched: 20,
      changed: 20,
    });
  });

  it('runs a preview once, and not after it expired', async () => {
    let now = 1_000_000;
    const { service } = writes({ now: () => now });
    const once = await preview(service, '{ n: 1 }');
    await run(service, once.previewId);
    await expect(run(service, once.previewId)).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
      message: expect.stringContaining('expired') as string,
    });
    const late = await preview(service, '{ n: 2 }');
    now += 5 * 60_000;
    await expect(run(service, late.previewId)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(await docs().countDocuments({ n: 2 })).toBe(1);
  });

  it('refuses updates that would replace documents, and filters the server refuses', async () => {
    const { service } = writes();
    await expect(preview(service, '{}', '{ n: 1 }')).rejects.toMatchObject({
      code: 'INVALID_QUERY',
    });
    await expect(preview(service, '{ n: { $gtt: 1 } }')).rejects.toMatchObject({
      code: 'INVALID_QUERY',
      message: expect.stringContaining('$gtt') as string,
    });
    // An update operator the server does not know fails when it runs.
    const shown = await preview(service, '{ n: 1 }', '{ $sett: { a: 1 } }');
    await expect(run(service, shown.previewId)).rejects.toMatchObject({ code: 'WRITE_REFUSED' });
  });

  it('stops on the server when cancelled, saying what that means', async () => {
    await docs().insertMany(Array.from({ length: 3000 }, (_, i) => ({ _id: 100 + i, n: 0 })));
    const { service } = writes();
    const shown = await preview(service, SLOW, '{ $set: { touched: true } }');
    const requestId = randomUUID();
    const running = service.bulkRun({
      previewId: shown.previewId,
      requestId,
      confirmation: 'docs',
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(service.cancel(requestId)).resolves.toEqual({ cancelled: true });
    await expect(running).rejects.toMatchObject({
      code: 'CANCELLED',
      message: expect.stringContaining('stay changed') as string,
    });
    // The server stopped too: it is not still working through the documents.
    const ops = await client
      .db('admin')
      .aggregate([
        { $currentOp: {} },
        { $match: { 'command.comment': `burrowly-bulk:${requestId}` } },
      ])
      .toArray();
    expect(ops).toEqual([]);
    const touched = await docs().countDocuments({ touched: true });
    expect(touched).toBeLessThan(3020);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await docs().countDocuments({ touched: true })).toBe(touched);
  });

  it('stops at its server-side time limit', async () => {
    await docs().insertMany(Array.from({ length: 2000 }, (_, i) => ({ _id: 100 + i, n: 0 })));
    const { service } = writes({ bulkMaxTimeMs: 200 });
    const shown = await preview(service, SLOW, '{ $set: { touched: true } }');
    await expect(run(service, shown.previewId, 'docs')).rejects.toMatchObject({
      code: 'TIMEOUT',
      message: expect.stringContaining('stay changed') as string,
    });
  });

  it('sends no write, and gives no preview, on a read-only connection', async () => {
    const { service } = writes({ readOnly: true });
    await expect(preview(service, '{ n: 1 }')).rejects.toMatchObject({ code: 'READ_ONLY' });
    await expect(
      service.bulkRun({ previewId: randomUUID(), requestId: randomUUID() }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(sent.filter((name) => WRITE_COMMANDS.has(name))).toEqual([]);
    expect(await docs().countDocuments()).toBe(20);
  });
});
