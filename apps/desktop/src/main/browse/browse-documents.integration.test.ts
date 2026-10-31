// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import {
  Binary,
  BSON,
  BSONRegExp,
  Code,
  DBRef,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  MongoClient,
  ObjectId,
  Timestamp,
  UUID,
  type Document,
} from 'mongodb';
import { type MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  defaultConnectionForm,
  type ConnectionProfile,
  type FindDocumentsRequest,
} from '@burrowly/shared';
import { ConnectionService } from '../connections/connection-service';
import { makeLogger } from '../connections/test-helpers';
import { BrowseService } from './browse-service';
import { startMongod } from '../test-mongod';

/*
 * Document paging against a real mongod: BSON types, stable paging over many
 * documents, size limits and cancellation. `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000001';
const MANY = 100_000;

let server: MongoMemoryServer;
let seed: MongoClient;
let connections: ConnectionService;

beforeAll(async () => {
  server = await startMongod();
  seed = new MongoClient(server.getUri());
  const db = seed.db('docs');

  // 7 groups give many ties, so only the _id tiebreaker keeps pages stable.
  const many = db.collection('many');
  for (let start = 0; start < MANY; start += 10_000) {
    await many.insertMany(
      Array.from({ length: 10_000 }, (_, i) => ({ n: start + i, group: (start + i) % 7 })),
      { ordered: false },
    );
  }
  await db.createCollection('big_many', { viewOn: 'many', pipeline: [{ $match: { group: 0 } }] });
  await db.createCollection('readings', { timeseries: { timeField: 'at' } });
  await db.collection('readings').insertMany([{ at: new Date() }, { at: new Date() }]);

  const port = Number(new URL(server.getUri()).port);
  const profile: ConnectionProfile = {
    id: CONNECTION_ID,
    name: 'Test',
    folder: '',
    color: 'none',
    readOnly: false,
    rememberHistory: true,
    editorMode: 'form',
    connection: { ...defaultConnectionForm(), hosts: [{ host: '127.0.0.1', port }] },
    createdAt: '2026-10-30T00:00:00.000Z',
    updatedAt: '2026-10-30T00:00:00.000Z',
  };
  connections = new ConnectionService({
    store: {
      getWithSecrets: () => Promise.resolve({ profile, secrets: {} }),
      pinHostKey: () => Promise.resolve(),
    },
    logger: makeLogger(),
    onStateChanged: () => undefined,
    timeoutMs: 3_000,
  });
  await connections.connect({ id: CONNECTION_ID });
}, 180_000);

afterAll(async () => {
  await connections?.closeAll();
  await seed?.close();
  await server?.stop();
});

function browse(options: { pageBudget?: number } = {}) {
  return new BrowseService({ sessions: connections, logger: makeLogger(), ...options });
}

function page(
  collection: string,
  overrides: Partial<FindDocumentsRequest> = {},
): FindDocumentsRequest {
  return {
    requestId: randomUUID(),
    connectionId: CONNECTION_ID,
    database: 'docs',
    collection,
    sort: [],
    skip: 0,
    limit: 50,
    ...overrides,
  };
}

const parse = (text: string): Document => BSON.EJSON.parse(text, { relaxed: false }) as Document;

describe('find', () => {
  it('keeps every BSON type intact', async () => {
    const original = {
      _id: new ObjectId(),
      int32: new Int32(7),
      int64: Long.fromString('9007199254740993'),
      double: new Double(1),
      negativeZero: new Double(-0),
      notANumber: new Double(NaN),
      infinity: new Double(Infinity),
      decimal: Decimal128.fromString('12345678901234567890.123456789'),
      before1970: new Date('1901-12-13T20:45:52.000Z'),
      farFuture: new Date('9999-12-31T23:59:59.999Z'),
      binary: new Binary(Buffer.from([0, 1, 2, 255]), 0),
      uuid: new UUID('0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a'),
      regex: new BSONRegExp('^a.c$', 'imsux'),
      timestamp: new Timestamp({ t: 1_700_000_000, i: 3 }),
      min: new MinKey(),
      max: new MaxKey(),
      code: new Code('function () { return 1; }'),
      ref: new DBRef('other', new ObjectId()),
      nested: { list: [new Int32(1), 'two', null, true, { deep: new Long(3) }] },
      text: 'naïve ☕ 文字',
    };
    await seed.db('docs').collection('types').insertOne(original);

    const { documents } = await browse().find(page('types'));
    expect(documents).toHaveLength(1);
    expect(documents[0]).toBe(BSON.EJSON.stringify(original, { relaxed: false }));
    const parsed = parse(documents[0]!);
    expect(parsed['int32']).toBeInstanceOf(Int32);
    expect(parsed['double']).toBeInstanceOf(Double);
    expect(parsed['int64']).toBeInstanceOf(Long);
    expect((parsed['regex'] as BSONRegExp).options).toBe('imsux');
  });

  it('sorts by _id by default and reports whether more pages follow', async () => {
    const service = browse();
    const first = await service.find(page('many', { limit: 3 }));
    expect(first.documents.map((d) => (parse(d)['n'] as Int32).value)).toEqual([0, 1, 2]);
    expect(first).toMatchObject({ hasMore: true, truncatedBySize: false });

    const last = await service.find(page('many', { skip: MANY - 2, limit: 3 }));
    expect(last.documents).toHaveLength(2);
    expect(last.hasMore).toBe(false);
  });

  it('pages through every document exactly once when sort keys tie', async () => {
    const service = browse();
    const seen = new Set<string>();
    let previousGroup = -1;
    for (let skip = 0; ; skip += 1_000) {
      const result = await service.find(page('many', { sort: [['group', 1]], skip, limit: 1_000 }));
      for (const text of result.documents) {
        const doc = parse(text);
        const group = (doc['group'] as Int32).value;
        expect(group).toBeGreaterThanOrEqual(previousGroup);
        previousGroup = group;
        seen.add((doc['_id'] as ObjectId).toHexString());
      }
      if (!result.hasMore) break;
    }
    expect(seen.size).toBe(MANY);
  }, 120_000);

  it('honours descending sorts on several fields', async () => {
    const { documents } = await browse().find(
      page('many', {
        sort: [
          ['group', -1],
          ['n', -1],
        ],
        limit: 2,
      }),
    );
    expect(documents.map((d) => (parse(d)['n'] as Int32).value)).toEqual([99_994, 99_987]);
  });

  it('stops a page early when its documents are large, but always sends one', async () => {
    const big = seed.db('docs').collection('big');
    await big.insertMany(Array.from({ length: 5 }, (_, i) => ({ i, blob: 'x'.repeat(400) })));

    const small = await browse({ pageBudget: 1_000 }).find(page('big', { limit: 5 }));
    expect(small.documents).toHaveLength(2);
    expect(small).toMatchObject({ hasMore: true, truncatedBySize: true });

    const tiny = await browse({ pageBudget: 10 }).find(page('big', { limit: 5 }));
    expect(tiny.documents).toHaveLength(1);
  });

  it('returns an empty page for a collection that does not exist', async () => {
    await expect(browse().find(page('missing'))).resolves.toEqual({
      documents: [],
      hasMore: false,
      truncatedBySize: false,
    });
  });

  it('pages through a view', async () => {
    const { documents } = await browse().find(page('big_many', { limit: 2 }));
    expect(documents.map((d) => (parse(d)['group'] as Int32).value)).toEqual([0, 0]);
  });
});

describe('cancel', () => {
  it('aborts a request that is running', async () => {
    const service = browse();
    const request = page('many', { sort: [['group', -1]], limit: 1_000 });
    const pending = service.find(request);
    expect(service.cancel(request.requestId)).toEqual({ cancelled: true });
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
    // Finished requests are forgotten.
    expect(service.cancel(request.requestId)).toEqual({ cancelled: false });
  });

  it('refuses a request id that is already running', async () => {
    const service = browse();
    const request = page('many');
    const first = service.find(request);
    await expect(service.find(request)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(first).resolves.toMatchObject({ hasMore: true });
  });
});

describe('count', () => {
  const count = (collection: string, type: 'collection' | 'view' | 'timeseries') =>
    browse().count({
      requestId: randomUUID(),
      connectionId: CONNECTION_ID,
      database: 'docs',
      collection,
      type,
    });

  it('estimates collections from metadata', async () => {
    await expect(count('many', 'collection')).resolves.toEqual({ count: MANY, estimated: true });
  });

  it('counts views and time-series collections', async () => {
    await expect(count('big_many', 'view')).resolves.toEqual({
      count: Math.ceil(MANY / 7),
      estimated: false,
    });
    await expect(count('readings', 'timeseries')).resolves.toEqual({
      count: 2,
      estimated: false,
    });
  });
});

describe('collection details', () => {
  beforeAll(async () => {
    const db = seed.db('details');
    await db.createCollection('capped', { capped: true, size: 4096, max: 10 });
    await db.collection('capped').insertMany([{ a: 1 }, { a: 2 }]);
    await db.createCollection('people', {
      validator: { $jsonSchema: { bsonType: 'object', required: ['email'] } },
      validationLevel: 'moderate',
      validationAction: 'warn',
    });
    const people = db.collection('people');
    await people.insertMany([
      { email: 'a@example.com', age: 30, createdAt: new Date() },
      { email: 'b@example.com', age: 12, createdAt: new Date() },
    ]);
    await people.createIndex({ email: 1 }, { unique: true });
    await people.createIndex({ createdAt: 1 }, { expireAfterSeconds: 3600 });
    await people.createIndex({ age: -1 }, { partialFilterExpression: { age: { $gt: 18 } } });
    await people.createIndex({ bio: 'text' }, { weights: { bio: 5 }, hidden: true });
    await people.find({ email: 'a@example.com' }).toArray();
    await db.createCollection('adults', {
      viewOn: 'people',
      pipeline: [{ $match: { age: { $gt: 18 } } }],
    });
  });

  const ns = (collection: string) => ({
    connectionId: CONNECTION_ID,
    database: 'details',
    collection,
  });

  it('reads storage statistics', async () => {
    const { stats, shards } = await browse().collectionStats({
      requestId: randomUUID(),
      ...ns('people'),
    });
    expect(shards).toEqual([]);
    expect(stats).toMatchObject({ count: 2, nindexes: 5, capped: false });
    expect(Object.keys(stats.indexSizes).sort()).toEqual(
      ['_id_', 'age_-1', 'bio_text', 'createdAt_1', 'email_1'].sort(),
    );
    expect(stats.size).toBeGreaterThan(0);
  });

  it('reads the limits of a capped collection', async () => {
    const { stats } = await browse().collectionStats({ requestId: randomUUID(), ...ns('capped') });
    expect(stats).toMatchObject({ count: 2, capped: true, max: 10 });
    expect(stats.maxSize).toBeGreaterThanOrEqual(4096);
  });

  it('refuses statistics for a view', async () => {
    await expect(
      browse().collectionStats({ requestId: randomUUID(), ...ns('adults') }),
    ).rejects.toMatchObject({ code: 'DATABASE_ERROR' });
  });

  it('lists indexes with their kinds, options and usage', async () => {
    const { indexes, usageAvailable } = await browse().listIndexes(ns('people'));
    expect(usageAvailable).toBe(true);
    const byName = new Map(indexes.map((index) => [index.name, index]));
    expect(byName.get('email_1')).toMatchObject({ key: [['email', '1']], unique: true });
    expect(byName.get('email_1')?.usage?.ops).toBeGreaterThanOrEqual(1);
    expect(byName.get('createdAt_1')).toMatchObject({ expireAfterSeconds: 3600 });
    expect(byName.get('age_-1')).toMatchObject({
      key: [['age', '-1']],
      partialFilterExpression: '{"age":{"$gt":{"$numberInt":"18"}}}',
    });
    const text = byName.get('bio_text');
    expect(text).toMatchObject({
      hidden: true,
      key: [
        ['_fts', 'text'],
        ['_ftsx', '1'],
      ],
    });
    expect(text?.otherOptions).toContain('"weights"');
  });

  it('reads validation rules', async () => {
    await expect(browse().collectionOptions(ns('people'))).resolves.toMatchObject({
      type: 'collection',
      validator: '{"$jsonSchema":{"bsonType":"object","required":["email"]}}',
      validationLevel: 'moderate',
      validationAction: 'warn',
    });
  });

  it('reads a view definition', async () => {
    await expect(browse().collectionOptions(ns('adults'))).resolves.toMatchObject({
      type: 'view',
      viewOn: 'people',
      pipeline: '[{"$match":{"age":{"$gt":{"$numberInt":"18"}}}}]',
    });
  });

  it('reports a collection that does not exist', async () => {
    await expect(browse().collectionOptions(ns('missing'))).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
