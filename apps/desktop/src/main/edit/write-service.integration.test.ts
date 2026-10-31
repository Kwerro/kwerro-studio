// SPDX-License-Identifier: GPL-3.0-or-later

import { MongoClient, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { startMongod } from '../test-mongod';
import { WriteService, type WriteServiceOptions } from './write-service';

/*
 * The write service against a real mongod: what it reports about each kind
 * of collection, how real server refusals map, and that a read-only
 * connection sends no write at all. `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000001';
/** Commands that change data; none may be sent for a read-only connection. */
const WRITE_COMMANDS = new Set(['insert', 'update', 'delete', 'findAndModify', 'bulkWrite']);

let server: MongoMemoryServer;
let client: MongoClient;
const sent: string[] = [];

beforeAll(async () => {
  server = await startMongod();
  client = new MongoClient(server.getUri(), { monitorCommands: true });
  client.on('commandStarted', (event) => sent.push(event.commandName));
  await client.connect();
  const db = client.db('shop');
  await db.collection<{ _id: number; total: number }>('orders').insertOne({ _id: 1, total: 5 });
  await db.createCollection('log', { capped: true, size: 4096 });
  await db.createCollection('big_orders', {
    viewOn: 'orders',
    pipeline: [{ $match: { total: { $gt: 100 } } }],
  });
  await db.createCollection('readings', { timeseries: { timeField: 'at', metaField: 'sensor' } });
  await db.createCollection('people', {
    validator: { $jsonSchema: { required: ['name'] } },
  });
}, 180_000);

afterAll(async () => {
  await client.close();
  await server.stop();
});

/** The protected write path, as every write method uses it. */
class TestWrites extends WriteService {
  insert(collection: string, document: Document) {
    return this.write('test_insert', CONNECTION_ID, (live) =>
      live.db('shop').collection(collection).insertOne(document, { maxTimeMS: this.maxTimeMs }),
    );
  }
}

function makeService(readOnly: boolean) {
  const logger = makeLogger();
  const profiles = {
    profile: vi.fn(() => Promise.resolve({ readOnly })),
  } as unknown as WriteServiceOptions['profiles'];
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  return { service: new TestWrites({ profiles, operations, logger }), logger };
}

const target = (collection: string) => ({
  connectionId: CONNECTION_ID,
  database: 'shop',
  collection,
});

describe('WriteService against mongod', () => {
  it('describes each kind of collection', async () => {
    const { service } = makeService(true);
    await expect(service.targetInfo(target('orders'))).resolves.toEqual({
      type: 'collection',
      capped: false,
      shardKey: [],
      documentEdits: true,
    });
    await expect(service.targetInfo(target('log'))).resolves.toMatchObject({ capped: true });
    await expect(service.targetInfo(target('big_orders'))).resolves.toMatchObject({
      type: 'view',
    });
    await expect(service.targetInfo(target('readings'))).resolves.toMatchObject({
      type: 'timeseries',
    });
    await expect(service.targetInfo(target('missing'))).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('sends no write for a read-only connection', async () => {
    const { service } = makeService(true);
    sent.length = 0;
    await expect(service.insert('orders', { total: 7 })).rejects.toMatchObject({
      code: 'READ_ONLY',
    });
    expect(sent.filter((name) => WRITE_COMMANDS.has(name))).toEqual([]);
    expect(await client.db('shop').collection('orders').countDocuments({ total: 7 })).toBe(0);
  });

  it('writes for a writable connection', async () => {
    const { service } = makeService(false);
    sent.length = 0;
    await service.insert('orders', { total: 8 });
    expect(sent).toContain('insert');
    expect(await client.db('shop').collection('orders').countDocuments({ total: 8 })).toBe(1);
  });

  it('explains the refusals of a real server', async () => {
    const { service, logger } = makeService(false);
    await expect(service.insert('orders', { _id: 1 })).rejects.toMatchObject({
      code: 'WRITE_REFUSED',
      message: expect.stringMatching(/^Another document already has this value.*E11000/) as string,
    });
    await expect(service.insert('people', { age: 3 })).rejects.toMatchObject({
      code: 'WRITE_REFUSED',
      message: expect.stringContaining('validation rules') as string,
    });
    await expect(service.insert('big_orders', { total: 500 })).rejects.toMatchObject({
      code: 'WRITE_REFUSED',
      message: expect.stringContaining('Views are read-only') as string,
    });
    // Only codes reach the logs, never the server's message.
    const logged = JSON.stringify(vi.mocked(logger.info).mock.calls);
    expect(logged).not.toContain('E11000');
    expect(logged).toContain('"cause":11000');
  });
});
