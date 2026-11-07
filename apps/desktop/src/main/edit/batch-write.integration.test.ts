// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import {
  decodeBsonDocument,
  encodeBsonDocument,
  parseJsonFileDocument,
  type BsonDocument,
} from '@burrowly/core';
import type { ConflictMode, DataBatch } from '@burrowly/shared';
import { BSON, Decimal128, Long, MongoClient, ObjectId, type Db, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { UserFacingError } from '../ipc/user-facing-error';
import { startMongod } from '../test-mongod';
import type { BatchTarget } from './batch-write';
import { WriteService } from './write-service';

/*
 * Batches of an import or restore against a real mongod: every conflict
 * mode, hostile documents, read-only on each batch, and a killed batch.
 * `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000001';
const DATABASE = 'batches';
const WRITE_COMMANDS = new Set(['insert', 'update', 'delete', 'findAndModify', 'bulkWrite']);

type AnyId = Document & { _id: unknown };

let server: MongoMemoryServer;
let client: MongoClient;
let db: Db;
const sent: { name: string; comment: unknown; bypass: unknown; updates: unknown }[] = [];
let readOnly = false;

/** The file's text, as the data host would send it. */
function bytesOf(json: string): Uint8Array {
  const parsed = parseJsonFileDocument(json);
  if (!parsed.ok) throw new Error(parsed.error.code);
  return encodeBsonDocument(parsed.value);
}

const batchOf = (...documents: Uint8Array[]): DataBatch => ({
  documents: documents.length,
  bytes: Buffer.concat(documents),
});

const json = (...documents: string[]) => batchOf(...documents.map(bytesOf));

function service(logger = makeLogger()) {
  const sessions = { client: () => client };
  return new WriteService({
    profiles: { profile: vi.fn(() => Promise.resolve({ readOnly })) } as never,
    operations: new ReadOperations({ sessions, logger }),
    logger,
  });
}

function target(collection: string, mode: ConflictMode, extra: Partial<BatchTarget> = {}) {
  return {
    jobId: randomUUID(),
    connectionId: CONNECTION_ID,
    database: DATABASE,
    collection,
    mode,
    bypassValidation: false,
    ...extra,
  };
}

const stored = (collection: string) =>
  db.collection<AnyId>(collection).find({}).sort({ _id: 1 }).toArray();

beforeAll(async () => {
  server = await startMongod({ instance: { args: ['--setParameter', 'enableTestCommands=1'] } });
  client = new MongoClient(server.getUri(), { monitorCommands: true });
  client.on('commandStarted', ({ commandName, command }) => {
    const { comment, bypassDocumentValidation: bypass, updates } = command;
    sent.push({ name: commandName, comment, bypass, updates });
  });
  await client.connect();
}, 180_000);

afterAll(async () => {
  await client?.close();
  await server?.stop();
});

beforeEach(async () => {
  readOnly = false;
  db = client.db(DATABASE);
  await db.dropDatabase();
  const people = db.collection<AnyId>('people');
  await people.createIndex({ email: 1 }, { unique: true, sparse: true });
  await people.insertMany([
    { _id: 1, name: 'stored', email: 'one@example.com', keep: true },
    { _id: 2, name: 'also stored' },
  ]);
  sent.length = 0;
});

describe('new documents', () => {
  it.each(['stop', 'skip', 'replace', 'merge'] as const)('are written in %s mode', async (mode) => {
    const outcome = await service().writeBatch(
      target('people', mode),
      json('{"_id":10,"name":"a"}', '{"_id":11,"name":"b"}'),
    );
    expect(outcome).toMatchObject({
      inserted: 2,
      updated: 0,
      skipped: 0,
      failed: 0,
      stopped: false,
    });
    expect(await stored('people')).toHaveLength(4);
  });

  it.each(['stop', 'skip', 'replace', 'merge'] as const)(
    'with no _id get one from the server in %s mode',
    async (mode) => {
      const outcome = await service().writeBatch(target('fresh', mode), json('{"a":1}', '{"a":2}'));
      expect(outcome).toMatchObject({ inserted: 2, failed: 0 });
      const found = await stored('fresh');
      expect(found).toHaveLength(2);
      expect(found[0]?._id).toBeInstanceOf(ObjectId);
    },
  );

  it('are stored byte for byte, field order and every type kept', async () => {
    const documents = [
      BSON.serialize({
        _id: 1,
        z: 1,
        long: Long.fromString('9007199254740993'),
        double: new BSON.Double(1),
        decimal: Decimal128.fromString('1.10'),
        nested: { z: 1, b: 2 },
      }),
    ];
    // Keys that look like numbers, which a plain object would move to the front.
    documents.push(
      encodeBsonDocument({
        type: 'document',
        fields: [
          ['_id', { type: 'int32', value: '2' }],
          ['z', { type: 'int32', value: '1' }],
          ['2', { type: 'int32', value: '2' }],
          [
            'n',
            {
              type: 'document',
              fields: [
                ['z', { type: 'int32', value: '1' }],
                ['2', { type: 'int32', value: '2' }],
              ],
            },
          ],
        ],
      }),
    );
    await service().writeBatch(target('exact', 'skip'), batchOf(...documents));
    const raw = await db
      .collection('exact')
      .find<Uint8Array>({}, { raw: true, sort: { _id: 1 } })
      .toArray();
    expect(raw.map((bytes) => Buffer.from(bytes).toString('hex'))).toEqual(
      documents.map((bytes) => Buffer.from(bytes).toString('hex')),
    );
  });
});

describe('an _id that already exists', () => {
  const clash = () => json('{"_id":1,"name":"new"}', '{"_id":10,"name":"fresh"}');

  it('stops the run in stop mode, keeping what came before it', async () => {
    const outcome = await service().writeBatch(
      target('people', 'stop'),
      json('{"_id":10,"name":"before"}', '{"_id":1,"name":"new"}', '{"_id":11,"name":"after"}'),
    );
    expect(outcome).toMatchObject({
      inserted: 1,
      failed: 1,
      stopped: true,
      failures: [{ index: 1, code: 'duplicateKey' }],
    });
    expect(outcome.message).toContain('already has this value');
    const ids = (await stored('people')).map(({ _id }) => _id);
    expect(ids).toEqual([1, 2, 10]);
  });

  it('is left alone and counted in skip mode, and the rest are written', async () => {
    const outcome = await service().writeBatch(target('people', 'skip'), clash());
    expect(outcome).toMatchObject({ inserted: 1, skipped: 1, failed: 0, stopped: false });
    expect((await stored('people'))[0]).toMatchObject({ name: 'stored', keep: true });
  });

  it('is replaced whole in replace mode', async () => {
    const outcome = await service().writeBatch(target('people', 'replace'), clash());
    expect(outcome).toMatchObject({ inserted: 1, updated: 1, failed: 0 });
    expect((await stored('people'))[0]).toEqual({ _id: 1, name: 'new' });
  });

  it('keeps its other fields in merge mode', async () => {
    const outcome = await service().writeBatch(target('people', 'merge'), clash());
    expect(outcome).toMatchObject({ inserted: 1, updated: 1, failed: 0 });
    expect((await stored('people'))[0]).toEqual({
      _id: 1,
      name: 'new',
      email: 'one@example.com',
      keep: true,
    });
  });

  it('counts a document replaced by its own value as updated', async () => {
    const same = json('{"_id":2,"name":"also stored"}');
    expect(await service().writeBatch(target('people', 'replace'), same)).toMatchObject({
      inserted: 0,
      updated: 1,
    });
  });
});

describe('another unique index', () => {
  const taken = () => json('{"_id":20,"email":"one@example.com"}');

  it.each(['skip', 'replace', 'merge'] as const)(
    'is a failure, not a skip, in %s mode',
    async (mode) => {
      const outcome = await service().writeBatch(target('people', mode), taken());
      expect(outcome).toMatchObject({
        skipped: 0,
        failed: 1,
        stopped: false,
        failures: [{ index: 0, code: 'duplicateKey' }],
      });
      expect(await stored('people')).toHaveLength(2);
    },
  );

  it('cannot be passed off as an _id clash by what the file holds', async () => {
    const hostile = '"index: _id_ dup key: "';
    await db
      .collection<AnyId>('people')
      .insertOne({ _id: 3, email: JSON.parse(hostile) as string });
    const outcome = await service().writeBatch(
      target('people', 'skip'),
      json(`{"_id":30,"email":${hostile}}`),
    );
    expect(outcome).toMatchObject({ skipped: 0, failed: 1 });
  });

  it('nor by the name of the collection', async () => {
    const name = 'x index: _id_ dup key: y';
    const named = db.collection<AnyId>(name);
    await named.createIndex({ email: 1 }, { unique: true });
    await named.insertOne({ _id: 1, email: 'a' });
    const outcome = await service().writeBatch(target(name, 'skip'), json('{"_id":2,"email":"a"}'));
    expect(outcome).toMatchObject({ skipped: 0, failed: 1 });
    const same = await service().writeBatch(target(name, 'skip'), json('{"_id":1,"email":"b"}'));
    expect(same).toMatchObject({ skipped: 1, failed: 0 });
  });
});

describe('hostile documents', () => {
  it('cannot reach other documents with an operator for an _id', async () => {
    for (const mode of ['replace', 'merge'] as const) {
      const outcome = await service().writeBatch(
        target('people', mode),
        json('{"_id":{"$gt":0},"name":"everyone"}'),
      );
      expect(outcome.inserted + outcome.updated).toBe(0);
      expect(outcome.failed).toBe(1);
    }
    const names = (await stored('people')).map(({ name }) => name as string);
    expect(names).toEqual(['stored', 'also stored']);
  });

  it.each(['replace', 'merge'] as const)(
    'send an _id as a value, never as an operator, in %s mode',
    async (mode) => {
      await service().writeBatch(target('people', mode), json('{"_id":{"$gt":0}}'));
      const { updates } = sent.find(({ name }) => name === 'update') ?? {};
      const [{ q }] = updates as [{ q: Document }];
      expect(BSON.EJSON.stringify(q)).toBe('{"_id":{"$eq":{"$gt":0}}}');
    },
  );

  it('keep an _id of null as it is', async () => {
    await service().writeBatch(target('fresh', 'skip'), json('{"_id":null,"a":1}'));
    expect(await stored('fresh')).toEqual([{ _id: null, a: 1 }]);
  });

  it('keep names with a dot or a dollar as names when merged', async () => {
    await service().writeBatch(
      target('people', 'merge'),
      json('{"_id":2,"a.b":1,"$odd":2,"name":{"$literal":"x"}}'),
    );
    const found = (await stored('people'))[1];
    expect(found).toEqual({
      _id: 2,
      name: { $literal: 'x' },
      'a.b': 1,
      $odd: 2,
    });
    expect(found).not.toHaveProperty('a');
  });

  it('do not change the type of what a merge sets', async () => {
    await service().writeBatch(
      target('people', 'merge'),
      json('{"_id":2,"n":{"$numberLong":"7"}}'),
    );
    const raw = await db
      .collection('people')
      .find<Uint8Array>({ _id: 2 as never }, { raw: true })
      .toArray();
    const value = decodeBsonDocument(raw[0] as Uint8Array).fields.find(([key]) => key === 'n');
    expect(value?.[1]).toEqual({ type: 'int64', value: '7' });
  });

  it('count a document that cannot be decoded, and write the rest', async () => {
    const bad = Uint8Array.of(8, 0, 0, 0, 0xee, 0x61, 0, 0);
    const outcome = await service().writeBatch(
      target('fresh', 'skip'),
      batchOf(bytesOf('{"_id":1}'), bad, bytesOf('{"_id":2}')),
    );
    expect(outcome).toMatchObject({
      inserted: 2,
      failed: 1,
      failures: [{ index: 1, code: 'document-bad-type' }],
    });
  });

  it('stop at it in stop mode, writing what came before', async () => {
    const bad = Uint8Array.of(8, 0, 0, 0, 0xee, 0x61, 0, 0);
    const outcome = await service().writeBatch(
      target('fresh', 'stop'),
      batchOf(bytesOf('{"_id":1}'), bad, bytesOf('{"_id":2}')),
    );
    expect(outcome).toMatchObject({ inserted: 1, failed: 1, stopped: true });
    expect(await stored('fresh')).toEqual([{ _id: 1 }]);
  });

  it('count the deprecated types the driver cannot send, and change nothing', async () => {
    const withUndefined: BsonDocument = {
      type: 'document',
      fields: [
        ['_id', { type: 'int32', value: '1' }],
        ['u', { type: 'undefined' }],
      ],
    };
    const outcome = await service().writeBatch(
      target('fresh', 'skip'),
      batchOf(encodeBsonDocument(withUndefined), bytesOf('{"_id":2}')),
    );
    expect(outcome).toMatchObject({
      inserted: 1,
      failed: 1,
      failures: [{ index: 0, code: 'unsupportedType' }],
    });
    expect(await stored('fresh')).toEqual([{ _id: 2 }]);
  });

  it('report the right document when refusals and bad documents mix', async () => {
    const bad = Uint8Array.of(8, 0, 0, 0, 0xee, 0x61, 0, 0);
    const outcome = await service().writeBatch(
      target('people', 'skip'),
      batchOf(bad, bytesOf('{"_id":40}'), bytesOf('{"_id":41,"email":"one@example.com"}')),
    );
    expect(outcome.failures).toEqual([
      { index: 0, code: 'document-bad-type' },
      { index: 2, code: 'duplicateKey' },
    ]);
  });
});

describe('validation', () => {
  beforeEach(async () => {
    await db.createCollection('rules', { validator: { a: { $type: 'int' } } });
  });
  const mixed = () => json('{"_id":1,"a":"text"}', '{"_id":2,"a":1}');

  it('stays on by default, and refuses by document', async () => {
    const outcome = await service().writeBatch(target('rules', 'skip'), mixed());
    expect(outcome).toMatchObject({
      inserted: 1,
      failed: 1,
      failures: [{ index: 0, code: 'validation' }],
    });
    expect(sent.find(({ name }) => name === 'insert')?.bypass).toBeUndefined();
  });

  it('can be bypassed when asked', async () => {
    const outcome = await service().writeBatch(
      target('rules', 'skip', { bypassValidation: true }),
      mixed(),
    );
    expect(outcome).toMatchObject({ inserted: 2, failed: 0 });
  });
});

describe('special collections', () => {
  it('ends the run at a view, with what the server says', async () => {
    await db.createCollection('view', { viewOn: 'people', pipeline: [] });
    const outcome = await service().writeBatch(target('view', 'skip'), json('{"_id":1}'));
    expect(outcome).toMatchObject({ inserted: 0, failed: 1, stopped: true });
    expect(outcome.message).toContain('Views are read-only');
  });

  it('writes to a time-series collection', async () => {
    await db.createCollection('series', { timeseries: { timeField: 't' } });
    const outcome = await service().writeBatch(
      target('series', 'skip'),
      json('{"t":{"$date":"2024-05-01T00:00:00Z"},"v":1}'),
    );
    expect(outcome).toMatchObject({ inserted: 1, failed: 0 });
  });
});

describe('read-only', () => {
  it('sends nothing for a read-only connection', async () => {
    readOnly = true;
    sent.length = 0;
    await expect(
      service().writeBatch(target('people', 'replace'), json('{"_id":1}')),
    ).rejects.toThrow('read-only');
    expect(sent.filter(({ name }) => WRITE_COMMANDS.has(name))).toEqual([]);
  });

  it('applies from the next batch when turned on during a run', async () => {
    const writes = service();
    const run = target('people', 'skip');
    await writes.writeBatch(run, json('{"_id":50}'));
    readOnly = true;
    sent.length = 0;
    const refused = await writes
      .writeBatch(run, json('{"_id":51}'))
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(UserFacingError);
    expect(refused).toMatchObject({ code: 'READ_ONLY' });
    expect(sent.filter(({ name }) => WRITE_COMMANDS.has(name))).toEqual([]);
    expect((await stored('people')).map(({ _id }) => _id)).toEqual([1, 2, 50]);
  });
});

describe('a batch on the server', () => {
  it('carries the job’s comment', async () => {
    const run = target('people', 'skip');
    await service().writeBatch(run, json('{"_id":60}'));
    expect(sent.find(({ name }) => name === 'insert')?.comment).toBe(
      `burrowly-import:${run.jobId}`,
    );
  });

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

  it('is killed by cancel, and the operation leaves the server', async () => {
    const writes = service();
    const run = target('people', 'skip');
    const comment = `burrowly-import:${run.jobId}`;
    await point('alwaysOn');
    try {
      const writing = writes.writeBatch(run, json('{"_id":70}', '{"_id":71}'));
      await vi.waitFor(async () => {
        expect(await operations(comment)).toHaveLength(1);
      });
      expect(await writes.cancel(run.jobId)).toEqual({ cancelled: true });
      await vi.waitFor(async () => {
        const [operation] = await operations(comment);
        expect(operation?.['killPending']).toBe(true);
      });
      await point('off');
      await vi.waitFor(async () => {
        expect(await operations(comment)).toEqual([]);
      });
      expect(await writing).toMatchObject({ stopped: true, failed: 0 });
    } finally {
      await point('off');
    }
  });

  it('logs no documents, values or server messages', async () => {
    const logger = makeLogger();
    await service(logger).writeBatch(
      target('people', 'stop'),
      json('{"_id":1,"name":"secret value"}'),
    );
    const logged = JSON.stringify(
      [logger.debug, logger.info, logger.warn, logger.error].flatMap(
        (method) => vi.mocked(method).mock.calls,
      ),
    );
    expect(logged).not.toContain('secret');
    expect(logged).not.toContain('E11000');
  });
});
