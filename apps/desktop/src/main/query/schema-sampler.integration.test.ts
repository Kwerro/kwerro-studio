// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import {
  Binary,
  BSONRegExp,
  Code,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  MongoClient,
  ObjectId,
  Timestamp,
} from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SampleSchemaRequest } from '@burrowly/shared';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { startMongod } from '../test-mongod';
import { SchemaSampler } from './schema-sampler';

/*
 * Schema sampling against a real mongod: every BSON type by its $type name,
 * nested and array paths, no values in the result, views, cancellation and
 * the time limit. `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000001';
/** A value that must never leave the server in a sample. */
const SECRET = 'ada.lovelace@example.com';

let server: MongoMemoryServer;
let client: MongoClient;

beforeAll(async () => {
  server = await startMongod();
  client = new MongoClient(server.getUri());
  const db = client.db('schema');
  await db.collection('types').insertMany([
    {
      int: new Int32(1),
      long: Long.fromString('9007199254740993'),
      double: new Double(1.5),
      decimal: Decimal128.fromString('1.10'),
      objectId: new ObjectId(),
      binary: new Binary(Buffer.from([1, 2]), 0),
      regex: new BSONRegExp('^a', 'i'),
      timestamp: new Timestamp({ t: 1, i: 1 }),
      min: new MinKey(),
      max: new MaxKey(),
      code: new Code('function () {}'),
      date: new Date(),
      string: SECRET,
      bool: true,
      nil: null,
      address: { city: 'Oslo', geo: { lat: new Double(59.9) } },
      orders: [{ sku: 'a', qty: new Int32(1) }, { sku: 'b' }],
      tags: ['x', 'y'],
    },
    { string: new Int32(5), extra: 'only here' },
  ]);
  await db
    .collection('many')
    .insertMany(
      Array.from({ length: 5_000 }, (_, n) => ({ n, group: n % 7, [`rare${n % 500}`]: true })),
    );
  await db.createCollection('slow', {
    viewOn: 'many',
    pipeline: [
      {
        $match: {
          $expr: {
            $function: { body: 'function () { sleep(5); return true; }', args: [], lang: 'js' },
          },
        },
      },
    ],
  });
}, 180_000);

afterAll(async () => {
  await client?.close();
  await server?.stop();
});

function sampler() {
  const logger = makeLogger();
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  return { operations, logger, sampler: new SchemaSampler({ operations, logger }) };
}

const request = (collection: string): SampleSchemaRequest => ({
  requestId: randomUUID(),
  connectionId: CONNECTION_ID,
  database: 'schema',
  collection,
});

describe('schema sampling', () => {
  it('names every BSON type and finds nested and array paths', async () => {
    const result = await sampler().sampler.sample(request('types'));
    expect(result.sampled).toBe(2);
    const types = Object.fromEntries(
      result.fields.map((field) => [field.path, field.types.map((entry) => entry.type)]),
    );
    expect(types).toMatchObject({
      int: ['int'],
      long: ['long'],
      double: ['double'],
      decimal: ['decimal'],
      objectId: ['objectId'],
      binary: ['binData'],
      regex: ['regex'],
      timestamp: ['timestamp'],
      min: ['minKey'],
      max: ['maxKey'],
      code: ['javascript'],
      date: ['date'],
      bool: ['bool'],
      nil: ['null'],
      address: ['object'],
      'address.city': ['string'],
      'address.geo.lat': ['double'],
      orders: ['array'],
      'orders.sku': ['string'],
      'orders.qty': ['int'],
      tags: ['array'],
      extra: ['string'],
    });
    expect(types['string']?.sort()).toEqual(['int', 'string']);
  });

  it('returns names and types, never values', async () => {
    const { sampler: schema, logger } = sampler();
    const result = await schema.sample(request('types'));
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(JSON.stringify(result)).not.toContain('Oslo');
    const logged = JSON.stringify(
      Object.values(logger).map(
        (method) => (method as unknown as { mock: { calls: unknown[][] } }).mock.calls,
      ),
    );
    expect(logged).not.toContain(SECRET);
  });

  it('samples up to 1,000 documents of a larger collection', async () => {
    const result = await sampler().sampler.sample(request('many'));
    expect(result.sampled).toBe(1_000);
    expect(result.fields.find((field) => field.path === 'n')?.count).toBe(1_000);
    expect(result.fields.length).toBeGreaterThan(100);
  });

  it('stops at the time limit', async () => {
    const started = Date.now();
    await expect(sampler().sampler.sample(request('slow'))).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 30_000);

  it('can be cancelled through the shared operations', async () => {
    const { sampler: schema, operations } = sampler();
    const slow = request('slow');
    const pending = schema.sample(slow);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(operations.cancel(slow.requestId)).toEqual({ cancelled: true });
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('sends only an aggregate with $sample', async () => {
    const monitored = new MongoClient(server.getUri(), { monitorCommands: true });
    const sent: { name: string; pipeline?: unknown }[] = [];
    monitored.on('commandStarted', (event) => {
      sent.push({
        name: event.commandName,
        pipeline: (event.command as { pipeline?: unknown }).pipeline,
      });
    });
    await monitored.connect();
    try {
      const logger = makeLogger();
      const operations = new ReadOperations({ sessions: { client: () => monitored }, logger });
      await new SchemaSampler({ operations, logger }).sample(request('many'));
    } finally {
      await monitored.close();
    }
    const reads = sent.filter(
      (command) => !['hello', 'isMaster', 'ismaster', 'ping', 'endSessions'].includes(command.name),
    );
    expect(
      reads
        .map((command) => command.name)
        .every((name) => ['aggregate', 'getMore', 'killCursors'].includes(name)),
    ).toBe(true);
    expect(reads[0]?.pipeline).toEqual([{ $sample: { size: 1_000 } }]);
  });
});
