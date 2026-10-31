// SPDX-License-Identifier: GPL-3.0-or-later

import {
  BSON,
  Decimal128,
  Double,
  Int32,
  Long,
  MongoClient,
  ObjectId,
  type Document,
} from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRESERVE_TYPES } from '../browse/browse-service';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { startMongod } from '../test-mongod';
import { WriteService, type WriteServiceOptions } from './write-service';

/*
 * Inserting and deleting single documents against a real mongod: types and
 * field order kept, generated ids, refusals, capped and time-series
 * collections, views, and read-only connections. `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000001';
const WRITE_COMMANDS = new Set(['insert', 'update', 'delete', 'findAndModify', 'bulkWrite']);

let server: MongoMemoryServer;
let client: MongoClient;
const sent: string[] = [];

beforeAll(async () => {
  server = await startMongod();
  client = new MongoClient(server.getUri(), { monitorCommands: true });
  client.on('commandStarted', (event) => sent.push(event.commandName));
  await client.connect();
  const db = client.db('edit');
  await db.createCollection('log', { capped: true, size: 4096 });
  await db.createCollection('readings', { timeseries: { timeField: 'at', metaField: 'sensor' } });
  await db.createCollection('view', { viewOn: 'docs', pipeline: [] });
}, 180_000);

afterAll(async () => {
  await client.close();
  await server.stop();
});

beforeEach(async () => {
  await client.db('edit').collection('docs').deleteMany({});
  sent.length = 0;
});

function writes(readOnly = false) {
  const logger = makeLogger();
  const profiles = {
    profile: vi.fn(() => Promise.resolve({ readOnly })),
  } as unknown as WriteServiceOptions['profiles'];
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  return new WriteService({ profiles, operations, logger });
}

const target = (collection = 'docs') => ({
  connectionId: CONNECTION_ID,
  database: 'edit',
  collection,
});
const docs = (name = 'docs') => client.db('edit').collection<{ _id: unknown } & Document>(name);

describe('insertDocument against mongod', () => {
  it('inserts every type as written', async () => {
    const { id } = await writes().insertDocument({
      ...target(),
      document:
        '{ _id: 7, a: 1, b: NumberLong("2"), c: 3.0, d: NumberDecimal("4.10"), e: ISODate("2024-05-01T00:00:00Z") }',
    });
    expect(BSON.EJSON.parse(id)).toEqual({ _id: 7 });
    const stored = await docs().findOne({ _id: 7 } as Document, PRESERVE_TYPES);
    expect(stored?.['a']).toBeInstanceOf(Int32);
    expect(stored?.['b']).toBeInstanceOf(Long);
    expect(stored?.['c']).toBeInstanceOf(Double);
    expect(stored?.['d']).toEqual(Decimal128.fromString('4.10'));
    expect(stored?.['e']).toEqual(new Date('2024-05-01T00:00:00Z'));
  });

  it('gives a document without _id a new ObjectId, as its first field', async () => {
    const { id } = await writes().insertDocument({ ...target(), document: '{ "2": 1, w: 2 }' });
    const { _id } = BSON.EJSON.parse(id) as { _id: ObjectId };
    expect(_id).toBeInstanceOf(ObjectId);
    const raw = await docs().findOne({ _id } as Document, { raw: true });
    const bytes = Buffer.from(raw as unknown as Uint8Array).toString('latin1');
    // _id first, then the fields in the order written: "2" before w.
    expect(bytes.indexOf('_id\u0000')).toBeLessThan(bytes.indexOf('2\u0000'));
    expect(bytes.indexOf('2\u0000')).toBeLessThan(bytes.indexOf('w\u0000'));
  });

  it('explains duplicate keys and views', async () => {
    await docs().insertOne({ _id: 1 });
    await expect(
      writes().insertDocument({ ...target(), document: '{ _id: 1 }' }),
    ).rejects.toMatchObject({ code: 'WRITE_REFUSED' });
    await expect(
      writes().insertDocument({ ...target('view'), document: '{ a: 1 }' }),
    ).rejects.toMatchObject({
      code: 'WRITE_REFUSED',
      message: expect.stringContaining('Views are read-only') as string,
    });
  });

  it('inserts into capped and time-series collections', async () => {
    await writes().insertDocument({ ...target('log'), document: '{ line: "started" }' });
    await writes().insertDocument({
      ...target('readings'),
      document: '{ at: ISODate("2024-05-01T00:00:00Z"), sensor: "a", value: 1.5 }',
    });
    expect(await docs('log').countDocuments({ line: 'started' })).toBe(1);
    expect(await docs('readings').countDocuments({ sensor: 'a' })).toBe(1);
  });

  it('refuses text that does not parse, by position only', async () => {
    await expect(
      writes().insertDocument({ ...target(), document: '{ email: "ada@example.com" ' }),
    ).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
      message: expect.not.stringContaining('ada') as string,
    });
  });
});

describe('deleteDocument against mongod', () => {
  it('deletes by _id, and says when the document was already gone', async () => {
    await docs().insertMany([{ _id: 1 }, { _id: 2 }]);
    await expect(writes().deleteDocument({ ...target(), id: '1' })).resolves.toMatchObject({
      outcome: 'deleted',
    });
    await expect(writes().deleteDocument({ ...target(), id: '1' })).resolves.toEqual({
      outcome: 'gone',
    });
    expect(await docs().find().toArray()).toEqual([{ _id: 2 }]);
  });

  it('finds the _id by its type: Int32 1 and Int64 1 are both 1 to the server', async () => {
    const oid = new ObjectId();
    await docs().insertOne({ _id: oid });
    await expect(
      writes().deleteDocument({ ...target(), id: `ObjectId("${oid.toHexString()}")` }),
    ).resolves.toMatchObject({ outcome: 'deleted' });
  });

  it('refuses an _id that is not one value', async () => {
    await expect(
      writes().deleteDocument({ ...target(), id: '1 }, { $where: "true"' }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('deletes from capped and time-series collections', async () => {
    const { id: logId } = await writes().insertDocument({ ...target('log'), document: '{ n: 1 }' });
    const capped = BSON.EJSON.parse(logId) as { _id: ObjectId };
    await expect(
      writes().deleteDocument({ ...target('log'), id: `ObjectId("${capped._id.toHexString()}")` }),
    ).resolves.toMatchObject({ outcome: 'deleted' });

    const reading = await docs('readings').findOne({});
    const readingId: unknown = reading?._id;
    if (!(readingId instanceof ObjectId)) throw new Error('no reading');
    await expect(
      writes().deleteDocument({
        ...target('readings'),
        id: `ObjectId("${readingId.toHexString()}")`,
      }),
    ).resolves.toMatchObject({ outcome: 'deleted' });
  });
});

describe('read-only connections', () => {
  it('send no insert or delete', async () => {
    await docs().insertOne({ _id: 1 });
    sent.length = 0;
    const service = writes(true);
    await expect(
      service.insertDocument({ ...target(), document: '{ a: 1 }' }),
    ).rejects.toMatchObject({
      code: 'READ_ONLY',
    });
    await expect(service.deleteDocument({ ...target(), id: '1' })).rejects.toMatchObject({
      code: 'READ_ONLY',
    });
    expect(sent.filter((name) => WRITE_COMMANDS.has(name))).toEqual([]);
    expect(await docs().countDocuments()).toBe(1);
  });
});
