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
 * Script-mode writes against a real mongod: what each preview says (and
 * that it writes nothing), running exactly what was previewed, once;
 * read-only connections (nothing sent); confirmation; partial results;
 * the run's own comment and time limit; and nothing of the user's data
 * in the logs. `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000008';
const SECRET = 'ann@example.com';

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

const db = () => client.db('sw');
const coll = (name: string) => db().collection<{ _id: number | string } & Document>(name);

/** Commands that change data or schema, as sent. */
const WRITE_COMMANDS = new Set([
  'insert',
  'update',
  'delete',
  'findAndModify',
  'bulkWrite',
  'drop',
  'dropDatabase',
  'create',
  'createIndexes',
  'dropIndexes',
  'renameCollection',
  'collMod',
  'profile',
  'killOp',
  'validate',
  'createSearchIndexes',
  'updateSearchIndex',
  'dropSearchIndex',
]);
const writesSent = () => sent.filter((command) => WRITE_COMMANDS.has(command.name));

beforeEach(async () => {
  await db().dropDatabase();
  await coll('people').insertMany(Array.from({ length: 10 }, (_, i) => ({ _id: i, n: i })));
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

const preview = (service: WriteService, statement: string) =>
  service.scriptPreview({
    connectionId: CONNECTION_ID,
    database: 'sw',
    collection: 'people',
    statement,
  });

const run = (service: WriteService, previewId: string, confirmation?: string) =>
  service.scriptRun({
    previewId,
    requestId: randomUUID(),
    ...(confirmation !== undefined && { confirmation }),
  });

describe('script writes: preview and run', () => {
  it('previews an insertOne without writing, then inserts exactly it', async () => {
    const { service } = writes();
    const shown = await preview(service, 'db.people.insertOne({ _id: 100, email: "x@y" })');
    expect(shown).toMatchObject({
      operation: 'insertOne',
      target: { database: 'sw', collection: 'people' },
      facts: [
        { fact: 'inserts', count: 1 },
        { fact: 'total', count: 10 },
      ],
      samples: ['{"_id":{"$numberInt":"100"},"email":"x@y"}'],
      notes: ['noUndo'],
      confirm: { by: 'click' },
    });
    expect(writesSent()).toEqual([]);

    const done = await run(service, shown.previewId);
    expect(done.response).toEqual({
      operation: 'insertOne',
      target: { database: 'sw', collection: 'people' },
      counts: { inserted: 1 },
      ids: ['{"$numberInt":"100"}'],
      moreIds: false,
    });
    expect(done.history).toEqual({
      ref: { connectionId: CONNECTION_ID, database: 'sw', collection: 'people' },
      statement: 'db.people.insertOne({ _id: 100, email: "x@y" })',
    });
    expect(await coll('people').findOne({ _id: 100 })).toEqual({ _id: 100, email: 'x@y' });
  });

  it('keeps every BSON type it inserts', async () => {
    const { service } = writes();
    const shown = await preview(
      service,
      'db.people.insertOne({ _id: 200, l: NumberLong("9007199254740993"), d: 1.0, dec: NumberDecimal("1.10"), at: ISODate("2024-05-01T10:30:00.123Z"), id: ObjectId("64b7f0f0f0f0f0f0f0f0f0f0") })',
    );
    await run(service, shown.previewId);
    const raw = await client
      .db('sw')
      .collection('people')
      .findOne({ _id: 200 } as Document, { promoteLongs: false, promoteValues: false });
    const type = (field: string) => (raw?.[field] as { _bsontype?: string } | undefined)?._bsontype;
    expect(type('l')).toBe('Long');
    expect(String(raw?.['l'])).toBe('9007199254740993');
    expect(type('dec')).toBe('Decimal128');
    expect(type('d')).toBe('Double');
  });

  it('inserts into the collection the statement names, or the tab’s for a bare one', async () => {
    const { service } = writes();
    await run(service, (await preview(service, 'db.other.insertOne({ a: 1 })')).previewId);
    await run(service, (await preview(service, 'insertOne({ _id: 300 })')).previewId);
    expect(await coll('other').countDocuments()).toBe(1);
    expect(await coll('people').countDocuments({ _id: 300 })).toBe(1);
  });

  it('runs a deprecated insert as insertMany, and says so in the summary', async () => {
    const { service } = writes();
    const shown = await preview(service, 'db.people.insert([{ _id: 400 }, { _id: 401 }])');
    expect(shown.operation).toBe('insertMany');
    const done = await run(service, shown.previewId);
    expect(done.response).toMatchObject({ operation: 'insertMany', counts: { inserted: 2 } });
  });

  it('lists at most 100 inserted ids', async () => {
    const { service } = writes();
    const documents = Array.from({ length: 150 }, (_, i) => `{ _id: ${1000 + i} }`).join(', ');
    const shown = await preview(service, `db.people.insertMany([${documents}])`);
    expect(shown.facts[0]).toEqual({ fact: 'inserts', count: 150 });
    expect(shown.samples).toHaveLength(5);
    expect(shown.notes).toEqual(['ordered', 'noUndo']);
    const done = await run(service, shown.previewId);
    expect(done.response.counts).toEqual({ inserted: 150 });
    expect(done.response.ids).toHaveLength(100);
    expect(done.response.moreIds).toBe(true);
  });

  it('sends the run’s own comment and time limit, and the statement’s write concern', async () => {
    const { service } = writes();
    const shown = await preview(
      service,
      'db.people.insertMany([{ _id: 500 }], { comment: "theirs", writeConcern: { w: 1, j: true, wtimeout: 5000 }, bypassDocumentValidation: true })',
    );
    await run(service, shown.previewId);
    const insert = sent.find((command) => command.name === 'insert')?.command;
    expect(insert?.['comment']).toMatch(/^burrowly-script:/);
    expect(insert?.['maxTimeMS']).toBe(5 * 60_000);
    expect(insert?.['bypassDocumentValidation']).toBe(true);
    expect(insert?.['writeConcern']).toMatchObject({ w: 1, j: true, wtimeout: 5000 });
  });

  it('runs a preview once, and never after it expired', async () => {
    let now = 0;
    const { service } = writes({ now: () => now });
    const shown = await preview(service, 'db.people.insertOne({ _id: 600 })');
    await run(service, shown.previewId);
    await expect(run(service, shown.previewId)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    const later = await preview(service, 'db.people.insertOne({ _id: 601 })');
    now = 5 * 60_000;
    await expect(run(service, later.previewId)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(await coll('people').countDocuments({ _id: 601 })).toBe(0);
  });

  it('refuses statements that do not write, and writes not built yet, sending nothing', async () => {
    const { service } = writes();
    await expect(preview(service, 'db.people.find({})')).rejects.toMatchObject({
      code: 'INVALID_QUERY',
    });
    await expect(preview(service, 'db.people.insertOne(')).rejects.toMatchObject({
      code: 'INVALID_QUERY',
    });
    expect(writesSent()).toEqual([]);
  });
});

describe('script writes: read-only connections', () => {
  it('refuses the preview before anything is sent', async () => {
    const { service } = writes({ readOnly: () => true });
    await expect(preview(service, 'db.people.insertOne({ a: 1 })')).rejects.toMatchObject({
      code: 'READ_ONLY',
    });
    expect(sent).toEqual([]);
  });

  it('refuses the run when the connection became read-only after the preview', async () => {
    let readOnly = false;
    const { service } = writes({ readOnly: () => readOnly });
    const shown = await preview(service, 'db.people.insertOne({ _id: 700 })');
    readOnly = true;
    sent.length = 0;
    await expect(run(service, shown.previewId)).rejects.toMatchObject({ code: 'READ_ONLY' });
    expect(writesSent()).toEqual([]);
    expect(await coll('people').countDocuments({ _id: 700 })).toBe(0);
  });
});

describe('script writes: partial results', () => {
  it('says how many went in before an ordered insert stopped at an error', async () => {
    const { service } = writes();
    const shown = await preview(
      service,
      'db.people.insertMany([{ _id: 800 }, { _id: 801 }, { _id: 3 }, { _id: 802 }])',
    );
    await expect(run(service, shown.previewId)).rejects.toMatchObject({
      code: 'WRITE_REFUSED',
      message: expect.stringMatching(
        /^Inserted 2 of 4 documents, then stopped at an error; those inserted stay\. Another document already has this value/,
      ) as string,
    });
    expect(await coll('people').countDocuments({ _id: { $gte: 800 } })).toBe(2);
  });

  it('says how many failed when an unordered insert carried on', async () => {
    const { service } = writes();
    const shown = await preview(
      service,
      'db.people.insertMany([{ _id: 900 }, { _id: 1 }, { _id: 901 }, { _id: 2 }], { ordered: false })',
    );
    expect(shown.notes).toEqual(['unordered', 'noUndo']);
    await expect(run(service, shown.previewId)).rejects.toMatchObject({
      code: 'WRITE_REFUSED',
      message: expect.stringMatching(
        /^Inserted 2 of 4 documents; 2 could not be inserted\./,
      ) as string,
    });
    expect(await coll('people').countDocuments({ _id: { $gte: 900 } })).toBe(2);
  });
});

describe('script writes: logging', () => {
  it('logs the operation and counts, never the statement or its values', async () => {
    const { service, logger } = writes();
    const shown = await preview(service, `db.people.insertOne({ email: "${SECRET}" })`);
    await run(service, shown.previewId);
    const logged = JSON.stringify(
      [logger.debug, logger.info, logger.warn, logger.error].flatMap(
        (method) => vi.mocked(method).mock.calls,
      ),
    );
    expect(logged).toContain('edit.script_done');
    expect(logged).toContain('insertOne');
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain('people');
  });
});
