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
  // Test commands allow a failpoint that holds an index build, so Stop can be tested.
  server = await startMongod({ instance: { args: ['--setParameter', 'enableTestCommands=1'] } });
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

/** A filter that takes about 1 ms per document, so a write lasts long enough to stop. */
const SLOW =
  '{ $expr: { $function: { body: "function () { sleep(1); return true; }", args: [], lang: "js" } } }';

describe('script writes: updates, replaces and deletes', () => {
  it('previews an updateMany by what it matches, then changes exactly those documents', async () => {
    const { service } = writes();
    const shown = await preview(
      service,
      'db.people.updateMany({ n: { $lt: 5 } }, { $set: { low: true } })',
    );
    expect(shown).toMatchObject({
      operation: 'updateMany',
      facts: [
        { fact: 'matches', count: 5 },
        { fact: 'total', count: 10 },
      ],
      notes: ['noUndo'],
      confirm: { by: 'click' },
    });
    expect(shown.samples).toHaveLength(5);
    expect(writesSent()).toEqual([]);
    const done = await run(service, shown.previewId);
    expect(done.response).toMatchObject({ counts: { matched: 5, modified: 5 }, ids: [] });
    expect(await coll('people').countDocuments({ low: true })).toBe(5);
  });

  it('asks for the collection’s name before a change to every document, and sends nothing without it', async () => {
    const { service } = writes();
    for (const statement of [
      'db.people.updateMany({}, { $set: { all: true } })',
      'db.people.updateMany({ n: { $gte: 0 } }, { $set: { all: true } })',
      'db.people.deleteMany({})',
      // $where cannot be counted, so how many it reaches is unknown.
      'db.people.deleteMany({ $where: "this.n >= 0" })',
    ]) {
      const shown = await preview(service, statement);
      expect(shown.confirm).toEqual({ by: 'name', name: 'people', of: 'collection' });
      expect(shown.notes).toContain('everyDocument');
      await expect(run(service, shown.previewId)).rejects.toMatchObject({
        code: 'INVALID_REQUEST',
      });
      await expect(run(service, shown.previewId, 'People')).rejects.toMatchObject({
        code: 'INVALID_REQUEST',
      });
    }
    expect(writesSent()).toEqual([]);
    const shown = await preview(service, 'db.people.updateMany({}, { $set: { all: true } })');
    await run(service, shown.previewId, 'people');
    expect(await coll('people').countDocuments({ all: true })).toBe(10);
  });

  it('previews a write to one document by its first match, in the statement’s sort', async () => {
    const { service } = writes();
    const shown = await preview(
      service,
      'db.people.updateOne({ n: { $gte: 3 } }, { $inc: { n: 100 } }, { sort: { n: -1 } })',
    );
    expect(shown.facts[0]).toEqual({ fact: 'matchesFirst', count: 1 });
    expect(shown.samples).toEqual(['{"_id":{"$numberInt":"9"},"n":{"$numberInt":"9"}}']);
    expect(shown.confirm).toEqual({ by: 'click' });
    const done = await run(service, shown.previewId);
    expect(done.response.counts).toEqual({ matched: 1, modified: 1 });
    expect(await coll('people').findOne({ _id: 9 })).toEqual({ _id: 9, n: 109 });

    const none = await preview(service, 'db.people.deleteOne({ n: 999 })');
    expect(none.facts[0]).toEqual({ fact: 'matchesFirst', count: 0 });
  });

  it('upserts, saying it may, and lists the new id', async () => {
    const { service } = writes();
    const shown = await preview(
      service,
      'db.people.updateOne({ _id: 50 }, { $set: { n: 50 } }, { upsert: true })',
    );
    expect(shown.facts).toContainEqual({ fact: 'mayInsert' });
    const done = await run(service, shown.previewId);
    expect(done.response).toMatchObject({
      counts: { matched: 0, modified: 0, upserted: 1 },
      ids: ['{"$numberInt":"50"}'],
    });
  });

  it('runs pipeline updates, replaces whole documents and deletes', async () => {
    const { service } = writes();
    const go = async (statement: string, confirmation?: string) =>
      (await run(service, (await preview(service, statement)).previewId, confirmation)).response;

    await go(
      'db.people.updateMany({ n: { $lt: 2 } }, [{ $set: { twice: { $multiply: ["$n", 2] } } }])',
    );
    expect(await coll('people').findOne({ _id: 1 })).toEqual({ _id: 1, n: 1, twice: 2 });

    expect(await go('db.people.replaceOne({ _id: 2 }, { name: "two" })')).toMatchObject({
      counts: { matched: 1, modified: 1 },
    });
    expect(await coll('people').findOne({ _id: 2 })).toEqual({ _id: 2, name: 'two' });

    expect(await go('db.people.deleteOne({ n: { $gte: 8 } })')).toMatchObject({
      counts: { deleted: 1 },
    });
    expect(await go('db.people.deleteMany({ n: { $gte: 5 } })')).toMatchObject({
      counts: { deleted: 4 },
    });
    expect(await coll('people').countDocuments()).toBe(5);
  });

  it('sends the statement’s options and the run’s own comment and time limits', async () => {
    const { service } = writes();
    await coll('people').createIndex({ n: 1 }, { name: 'n_1' });
    const statement =
      'db.people.updateMany({ tags: "a" }, { $set: { "tags.$[t]": "b" } }, { arrayFilters: [{ t: "a" }], collation: { locale: "en" }, hint: "n_1", let: { x: 1 }, comment: "theirs" })';
    sent.length = 0;
    await run(service, (await preview(service, statement)).previewId);
    const update = sent.find((command) => command.name === 'update')?.command;
    expect(update?.['comment']).toMatch(/^burrowly-script:/);
    expect(update?.['maxTimeMS']).toBe(5 * 60_000);
    // Sent with its type kept: an Int32, as written.
    expect(String((update?.['let'] as Document)['x'])).toBe('1');
    expect((update?.['updates'] as Document[])[0]).toMatchObject({
      multi: true,
      arrayFilters: [{ t: 'a' }],
      collation: { locale: 'en' },
      hint: 'n_1',
    });
    // A write to one document has the single-document limit.
    sent.length = 0;
    await run(service, (await preview(service, 'db.people.deleteOne({ _id: 1 })')).previewId);
    expect(sent.find((command) => command.name === 'delete')?.command['maxTimeMS']).toBe(30_000);
  });

  it('runs deprecated update, remove and save as their modern operations', async () => {
    const { service } = writes();
    const go = async (statement: string, confirmation?: string) => {
      const shown = await preview(service, statement);
      return { shown, done: (await run(service, shown.previewId, confirmation)).response };
    };
    expect(
      (await go('db.people.update({}, { $set: { m: 1 } }, { multi: true })', 'people')).done,
    ).toMatchObject({
      operation: 'updateMany',
      counts: { matched: 10 },
    });
    expect((await go('db.people.update({ _id: 3 }, { only: true })')).done).toMatchObject({
      operation: 'replaceOne',
    });
    expect(await coll('people').findOne({ _id: 3 })).toEqual({ _id: 3, only: true });
    expect((await go('db.people.remove({ n: { $lt: 3 } }, true)')).done).toMatchObject({
      operation: 'deleteOne',
      counts: { deleted: 1 },
    });
    // save replaces the document with its _id, or inserts it when there is none.
    expect((await go('db.people.save({ _id: 4, saved: 1 })')).done).toMatchObject({
      operation: 'replaceOne',
      counts: { matched: 1 },
    });
    expect((await go('db.people.save({ _id: 77, saved: 2 })')).done).toMatchObject({
      operation: 'replaceOne',
      counts: { upserted: 1 },
      ids: ['{"$numberInt":"77"}'],
    });
    expect((await go('db.people.save({ fresh: true })')).done).toMatchObject({
      operation: 'insertOne',
      counts: { inserted: 1 },
    });
    expect(await coll('people').findOne({ _id: 4 })).toEqual({ _id: 4, saved: 1 });
  });

  it('stops a long change on the server, saying what it did stays done', async () => {
    await coll('slow').insertMany(Array.from({ length: 3000 }, (_, i) => ({ _id: i })));
    const { service } = writes();
    const shown = await preview(service, `db.slow.updateMany(${SLOW}, { $set: { seen: true } })`);
    const requestId = randomUUID();
    // The outcome is awaited from the start: the run may end while Stop is still waiting on killOp.
    const stopped = expect(
      service.scriptRun({ previewId: shown.previewId, requestId, confirmation: 'slow' }),
    ).rejects.toMatchObject({
      code: 'CANCELLED',
      message: expect.stringContaining('What it did before then stays done') as string,
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    await service.cancel(requestId);
    await stopped;
    expect(sent.some((command) => command.name === 'killOp')).toBe(true);
    const left = await client
      .db('admin')
      .aggregate([
        { $currentOp: { allUsers: true } },
        { $match: { 'command.comment': `burrowly-script:${requestId}` } },
      ])
      .toArray();
    expect(left).toEqual([]);
  });

  it('stops a change at its time limit', async () => {
    await coll('slow').insertMany(Array.from({ length: 3000 }, (_, i) => ({ _id: i })));
    const { service } = writes({ bulkMaxTimeMs: 300 });
    const shown = await preview(service, `db.slow.deleteMany(${SLOW})`);
    await expect(run(service, shown.previewId, 'slow')).rejects.toMatchObject({
      code: 'TIMEOUT',
      message: expect.stringContaining('took too long') as string,
    });
  });
});

describe('script writes: findOneAnd… and bulkWrite', () => {
  const go = async (service: WriteService, statement: string, confirmation?: string) =>
    (await run(service, (await preview(service, statement)).previewId, confirmation)).response;

  it('returns the document as it was before, or after when asked, with every type kept', async () => {
    const { service } = writes();
    const shown = await preview(
      service,
      'db.people.findOneAndUpdate({ n: { $gte: 5 } }, { $inc: { n: 1 } }, { sort: { n: -1 }, projection: { _id: 1, n: 1 } })',
    );
    expect(shown.facts[0]).toEqual({ fact: 'matchesFirst', count: 1 });
    expect(shown.samples).toEqual(['{"_id":{"$numberInt":"9"},"n":{"$numberInt":"9"}}']);
    expect(writesSent()).toEqual([]);
    const done = (await run(service, shown.previewId)).response;
    expect(done).toMatchObject({
      operation: 'findOneAndUpdate',
      counts: { matched: 1, modified: 1 },
      returned: { document: '{"_id":{"$numberInt":"9"},"n":{"$numberInt":"9"}}', when: 'before' },
    });
    expect(
      await go(
        service,
        'db.people.findOneAndUpdate({ _id: 9 }, { $set: { l: NumberLong("5") } }, { returnDocument: "after" })',
      ),
    ).toMatchObject({
      returned: {
        document: '{"_id":{"$numberInt":"9"},"n":{"$numberInt":"10"},"l":{"$numberLong":"5"}}',
        when: 'after',
      },
    });
    // The shell's older spelling, returnNewDocument, means the same.
    expect(
      await go(
        service,
        'db.people.findOneAndReplace({ _id: 8 }, { replaced: true }, { returnNewDocument: true })',
      ),
    ).toMatchObject({
      returned: { document: '{"_id":{"$numberInt":"8"},"replaced":true}', when: 'after' },
    });
  });

  it('says when nothing matched, and when an upsert inserted', async () => {
    const { service } = writes();
    expect(await go(service, 'db.people.findOneAndDelete({ n: 999 })')).toMatchObject({
      counts: { deleted: 0 },
      returned: { document: null },
    });
    expect(
      await go(
        service,
        'db.people.findOneAndUpdate({ _id: 60 }, { $set: { n: 60 } }, { upsert: true })',
      ),
    ).toMatchObject({
      counts: { matched: 0, modified: 0, upserted: 1 },
      ids: ['{"$numberInt":"60"}'],
      returned: { document: null, when: 'before' },
    });
    expect(await go(service, 'db.people.findOneAndDelete({ _id: 60 })')).toMatchObject({
      counts: { deleted: 1 },
      returned: { document: '{"_id":{"$numberInt":"60"},"n":{"$numberInt":"60"}}' },
    });
  });

  it('runs findAndModify as the findOneAnd… it stands for', async () => {
    const { service } = writes();
    expect(
      await go(
        service,
        'db.people.findAndModify({ query: { _id: 1 }, update: { $set: { x: 1 } }, new: true, fields: { x: 1 } })',
      ),
    ).toMatchObject({
      operation: 'findOneAndUpdate',
      returned: { document: '{"_id":{"$numberInt":"1"},"x":{"$numberInt":"1"}}', when: 'after' },
    });
    expect(
      await go(service, 'db.people.findAndModify({ query: { _id: 2 }, remove: true })'),
    ).toMatchObject({
      operation: 'findOneAndDelete',
      counts: { deleted: 1 },
    });
  });

  it('sends a findOneAnd…’s own time limit when lower than Burrowly’s, and never higher', async () => {
    const { service } = writes();
    await go(service, 'db.people.findOneAndDelete({ _id: 3 }, { maxTimeMS: 2000 })');
    expect(sent.find((command) => command.name === 'findAndModify')?.command['maxTimeMS']).toBe(
      2000,
    );
    sent.length = 0;
    await go(service, 'db.people.findOneAndDelete({ _id: 4 }, { maxTimeMS: 999999 })');
    expect(sent.find((command) => command.name === 'findAndModify')?.command['maxTimeMS']).toBe(
      30_000,
    );
  });

  it('previews a bulkWrite by its operations, and runs them all', async () => {
    const { service } = writes();
    const statement =
      'db.people.bulkWrite([{ insertOne: { document: { _id: 100 } } }, { insertOne: { document: { _id: 101 } } }, { updateMany: { filter: { n: { $lt: 3 } }, update: { $set: { low: true } } } }, { replaceOne: { filter: { _id: 5 }, replacement: { five: true } } }, { deleteOne: { filter: { _id: 9 } } }, { updateOne: { filter: { _id: 200 }, update: { $set: { n: 200 } }, upsert: true } }])';
    const shown = await preview(service, statement);
    expect(shown).toMatchObject({
      operation: 'bulkWrite',
      facts: [
        { fact: 'operations', name: 'insertOne', count: 2 },
        { fact: 'operations', name: 'updateOne', count: 1 },
        { fact: 'operations', name: 'updateMany', count: 1 },
        { fact: 'operations', name: 'replaceOne', count: 1 },
        { fact: 'operations', name: 'deleteOne', count: 1 },
        { fact: 'total', count: 10 },
      ],
      notes: ['ordered', 'noUndo'],
      confirm: { by: 'click' },
    });
    expect(writesSent()).toEqual([]);
    const done = (await run(service, shown.previewId)).response;
    expect(done).toMatchObject({
      counts: { inserted: 2, matched: 4, modified: 4, deleted: 1, upserted: 1 },
    });
    expect([...done.ids].sort()).toEqual([
      '{"$numberInt":"100"}',
      '{"$numberInt":"101"}',
      '{"$numberInt":"200"}',
    ]);
    expect(await coll('people').findOne({ _id: 5 })).toEqual({ _id: 5, five: true });
    expect(await coll('people').countDocuments({ low: true })).toBe(3);
  });

  it('asks for the name when a bulkWrite reaches every document', async () => {
    const { service } = writes();
    for (const statement of [
      'db.people.bulkWrite([{ deleteMany: { filter: {} } }])',
      'db.people.bulkWrite([{ updateMany: { filter: { n: { $gte: 0 } }, update: { $set: { a: 1 } } } }])',
    ]) {
      const shown = await preview(service, statement);
      expect(shown.confirm).toEqual({ by: 'name', name: 'people', of: 'collection' });
      await expect(run(service, shown.previewId)).rejects.toMatchObject({
        code: 'INVALID_REQUEST',
      });
    }
    expect(writesSent()).toEqual([]);
  });

  it('says what a bulkWrite did before an error, in order or not', async () => {
    const { service } = writes();
    const ordered = await preview(
      service,
      'db.people.bulkWrite([{ insertOne: { document: { _id: 300 } } }, { insertOne: { document: { _id: 1 } } }, { deleteOne: { filter: { _id: 2 } } }])',
    );
    await expect(run(service, ordered.previewId)).rejects.toMatchObject({
      code: 'WRITE_REFUSED',
      message: expect.stringMatching(
        /^Stopped at an error among 3 operations; what was done before it stays\. Done before the error: inserted 1\. Another document/,
      ) as string,
    });
    expect(await coll('people').countDocuments({ _id: 2 })).toBe(1);

    const unordered = await preview(
      service,
      'db.people.bulkWrite([{ insertOne: { document: { _id: 1 } } }, { deleteOne: { filter: { _id: 2 } } }], { ordered: false })',
    );
    await expect(run(service, unordered.previewId)).rejects.toMatchObject({
      code: 'WRITE_REFUSED',
      message: expect.stringMatching(
        /^1 of 2 operations failed; the others ran\. Done before the error: deleted 1\./,
      ) as string,
    });
    expect(await coll('people').countDocuments({ _id: 2 })).toBe(0);
  });
});

describe('script writes: indexes', () => {
  const go = async (service: WriteService, statement: string) =>
    (await run(service, (await preview(service, statement)).previewId)).response;
  const indexes = async () =>
    ((await coll('people').listIndexes().toArray()) as Document[]).map((index) => ({
      name: String(index['name']),
      hidden: index['hidden'] === true,
      unique: index['unique'] === true,
    }));

  it('previews an index build without building, then builds it with its options', async () => {
    const { service } = writes();
    const shown = await preview(
      service,
      'db.people.createIndex({ email: 1 }, { unique: true, sparse: true })',
    );
    expect(shown).toMatchObject({
      operation: 'createIndex',
      facts: [
        { fact: 'createsIndex', name: 'email_1' },
        { fact: 'total', count: 10 },
      ],
      notes: ['indexBuild'],
      confirm: { by: 'click' },
    });
    expect(writesSent()).toEqual([]);
    expect((await run(service, shown.previewId)).response.indexes).toEqual([
      { name: 'email_1', change: 'created' },
    ]);
    expect(await indexes()).toContainEqual({ name: 'email_1', hidden: false, unique: true });
    const created = sent.find((command) => command.name === 'createIndexes')?.command;
    expect(created?.['comment']).toMatch(/^burrowly-script:/);
    expect(created?.['maxTimeMS']).toBe(60 * 60_000);
  });

  it('says when an index of that name exists, and builds several at once', async () => {
    const { service } = writes();
    await coll('people').createIndex({ n: 1 });
    const shown = await preview(service, 'db.people.createIndex({ n: 1 })');
    expect(shown.facts).toContainEqual({ fact: 'indexExists', name: 'n_1' });
    expect(
      (await go(service, 'db.people.createIndexes([{ a: 1 }, { b: -1, c: 1 }])')).indexes,
    ).toEqual([
      { name: 'a_1', change: 'created' },
      { name: 'b_-1_c_1', change: 'created' },
    ]);
  });

  it('drops an index by name or key pattern, and every one but _id', async () => {
    const { service } = writes();
    await coll('people').createIndexes([
      { key: { a: 1 } },
      { key: { b: 1 }, name: 'bee' },
      { key: { c: 1 } },
    ]);
    expect((await go(service, 'db.people.dropIndex("a_1")')).indexes).toEqual([
      { name: 'a_1', change: 'dropped' },
    ]);
    expect((await go(service, 'db.people.dropIndex({ b: 1 })')).indexes).toEqual([
      { name: 'bee', change: 'dropped' },
    ]);
    const all = await preview(service, 'db.people.dropIndexes()');
    expect(all.facts).toEqual([{ fact: 'dropsIndex', name: 'c_1' }]);
    expect(all.notes).toEqual(['noUndo']);
    // Only what the preview found is dropped, never an index made since.
    await coll('people').createIndex({ d: 1 });
    await run(service, all.previewId);
    expect((await indexes()).map((index) => index.name).sort()).toEqual(['_id_', 'd_1']);
  });

  it('refuses to drop, hide or show an index that does not exist, sending nothing', async () => {
    const { service } = writes();
    for (const statement of [
      'db.people.dropIndex("nope")',
      'db.people.dropIndex({ nope: 1 })',
      'db.people.dropIndexes(["nope"])',
      'db.people.hideIndex("nope")',
      'db.people.dropIndexes()',
    ]) {
      await expect(preview(service, statement)).rejects.toMatchObject({ code: 'INVALID_QUERY' });
    }
    expect(writesSent()).toEqual([]);
  });

  it('hides an index from the planner and shows it again', async () => {
    const { service } = writes();
    await coll('people').createIndex({ n: 1 });
    expect((await go(service, 'db.people.hideIndex({ n: 1 })')).indexes).toEqual([
      { name: 'n_1', change: 'hidden' },
    ]);
    expect(await indexes()).toContainEqual({ name: 'n_1', hidden: true, unique: false });
    await go(service, 'db.people.unhideIndex("n_1")');
    expect(await indexes()).toContainEqual({ name: 'n_1', hidden: false, unique: false });
  });

  it('stops an index build on the server, leaving no index', async () => {
    const admin = client.db('admin');
    await admin.command({ configureFailPoint: 'hangAfterStartingIndexBuild', mode: 'alwaysOn' });
    try {
      const { service } = writes();
      const shown = await preview(service, 'db.people.createIndex({ held: 1 })');
      const requestId = randomUUID();
      // The outcome is awaited from the start: the build may end while Stop is still waiting on killOp.
      const stopped = expect(
        service.scriptRun({ previewId: shown.previewId, requestId }),
      ).rejects.toMatchObject({ code: 'CANCELLED' });
      await new Promise((resolve) => setTimeout(resolve, 500));
      await service.cancel(requestId);
      await stopped;
    } finally {
      await admin.command({ configureFailPoint: 'hangAfterStartingIndexBuild', mode: 'off' });
    }
    // The build was aborted, not left to finish.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect((await indexes()).map((index) => index.name)).not.toContain('held_1');
  });

  it('previews search index changes, which this server refuses to run', async () => {
    const { service } = writes();
    const shown = await preview(
      service,
      'db.people.createSearchIndex("default", { mappings: { dynamic: true } })',
    );
    expect(shown).toMatchObject({
      facts: [{ fact: 'createsSearchIndex', name: 'default' }],
      notes: ['searchAsync'],
    });
    const described = await preview(
      service,
      'db.people.createSearchIndex({ name: "vectors", type: "vectorSearch", definition: { fields: [] } })',
    );
    expect(described.facts).toEqual([{ fact: 'createsSearchIndex', name: 'vectors' }]);
    await expect(run(service, shown.previewId)).rejects.toBeInstanceOf(Error);
  });
});

describe('script writes: collections and databases', () => {
  const go = async (service: WriteService, statement: string, confirmation?: string) =>
    (await run(service, (await preview(service, statement)).previewId, confirmation)).response;
  const listed = async (name: string) =>
    (await db().listCollections({ name }).toArray())[0] as Document | undefined;

  it('creates a collection with its options, and says when the name is taken', async () => {
    const { service } = writes();
    const shown = await preview(
      service,
      'db.createCollection("logs", { capped: true, size: 1048576, validator: { $jsonSchema: { required: ["at"] } }, validationLevel: "moderate" })',
    );
    expect(shown).toMatchObject({
      target: { database: 'sw', collection: 'logs' },
      facts: [{ fact: 'createsCollection', name: 'logs' }],
      confirm: { by: 'click' },
    });
    expect(writesSent()).toEqual([]);
    expect(
      await go(
        service,
        'db.createCollection("logs", { capped: true, size: 1048576, validator: { $jsonSchema: { required: ["at"] } }, validationLevel: "moderate" })',
      ),
    ).toMatchObject({
      objects: [{ kind: 'collection', name: 'logs', change: 'created' }],
    });
    expect((await listed('logs'))?.['options']).toMatchObject({
      capped: true,
      validationLevel: 'moderate',
      validator: { $jsonSchema: { required: ['at'] } },
    });
    // The same collection again is accepted; different options are refused by the server.
    const same = await preview(service, 'db.createCollection("people")');
    expect(same.facts).toContainEqual({ fact: 'collectionExists', name: 'people' });
    await run(service, same.previewId);
    const taken = await preview(
      service,
      'db.createCollection("people", { capped: true, size: 4096 })',
    );
    await expect(run(service, taken.previewId)).rejects.toBeInstanceOf(Error);
  });

  it('creates a time-series collection and a view', async () => {
    const { service } = writes();
    await go(
      service,
      'db.createCollection("weather", { timeseries: { timeField: "at", metaField: "sensor" }, expireAfterSeconds: 86400 })',
    );
    expect((await listed('weather'))?.['type']).toBe('timeseries');
    const view = await preview(
      service,
      'db.createView("low", "people", [{ $match: { n: { $lt: 3 } } }])',
    );
    expect(view.facts).toEqual([
      { fact: 'createsView', name: 'low' },
      { fact: 'viewOn', name: 'people' },
    ]);
    expect((await run(service, view.previewId)).response.objects).toEqual([
      { kind: 'view', name: 'low', change: 'created' },
    ]);
    expect(await coll('low').countDocuments()).toBe(3);
  });

  it('renames a collection, asking for the target’s name before dropping it', async () => {
    const { service } = writes();
    await coll('other').insertOne({ _id: 1 });
    expect(await go(service, 'db.other.renameCollection("renamed")')).toMatchObject({
      objects: [{ kind: 'collection', name: 'other', change: 'renamed', to: 'renamed' }],
    });
    expect(await listed('renamed')).toBeDefined();

    await coll('third').insertOne({ _id: 1 });
    const refused = await preview(service, 'db.third.renameCollection("people")');
    expect(refused.facts).toContainEqual({ fact: 'collectionExists', name: 'people' });
    await expect(run(service, refused.previewId)).rejects.toBeInstanceOf(Error);

    const dropping = await preview(service, 'db.third.renameCollection("people", true)');
    expect(dropping.facts).toContainEqual({ fact: 'dropsTarget', name: 'people', count: 10 });
    expect(dropping.confirm).toEqual({ by: 'name', name: 'people', of: 'collection' });
    sent.length = 0;
    await expect(run(service, dropping.previewId)).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    expect(writesSent()).toEqual([]);
    await go(service, 'db.third.renameCollection("people", true)', 'people');
    expect(await coll('people').countDocuments()).toBe(1);
  });

  it('validates a collection and shows the server’s report', async () => {
    const { service } = writes();
    const shown = await preview(service, 'db.people.validate({ full: true })');
    expect(shown).toMatchObject({
      facts: [{ fact: 'validates', name: 'people' }],
      notes: ['locks'],
    });
    const done = (await run(service, shown.previewId)).response;
    expect(done.report?.valid).toBe(true);
    expect(done.report?.document).toContain('"nrecords"');
    expect(sent.find((command) => command.name === 'validate')?.command).toMatchObject({
      validate: 'people',
      full: true,
    });
  });

  it('drops a collection and a database only with their names typed', async () => {
    const { service } = writes();
    const drop = await preview(service, 'db.people.drop()');
    expect(drop).toMatchObject({
      facts: [
        { fact: 'dropsCollection', name: 'people' },
        { fact: 'total', count: 10 },
      ],
      confirm: { by: 'name', name: 'people', of: 'collection' },
    });
    await expect(run(service, drop.previewId, 'peoples')).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    expect(writesSent()).toEqual([]);
    expect(await go(service, 'db.people.drop()', 'people')).toMatchObject({
      objects: [{ kind: 'collection', name: 'people', change: 'dropped' }],
    });
    expect(await listed('people')).toBeUndefined();

    await coll('a').insertOne({ _id: 1 });
    await coll('b').insertOne({ _id: 1 });
    const dropDatabase = await preview(service, 'db.dropDatabase()');
    expect(dropDatabase).toMatchObject({
      target: { database: 'sw' },
      facts: [
        { fact: 'dropsDatabase', name: 'sw' },
        { fact: 'collections', count: 2 },
      ],
      confirm: { by: 'name', name: 'sw', of: 'database' },
    });
    await expect(run(service, dropDatabase.previewId)).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    await go(service, 'db.dropDatabase()', 'sw');
    expect(await db().listCollections().toArray()).toEqual([]);
  });

  it('sets the profiler’s level, saying what it was', async () => {
    const { service } = writes();
    try {
      const shown = await preview(service, 'db.setProfilingLevel(1, 50)');
      expect(shown.facts).toEqual([
        { fact: 'profilingFrom', count: 0 },
        { fact: 'profilingTo', count: 1 },
      ]);
      expect((await run(service, shown.previewId)).response.profiling).toEqual({ was: 0, now: 1 });
      const profile = sent.find(
        (command) => command.name === 'profile' && command.command['profile'] === 1,
      )?.command;
      // Sent with its type kept: an Int32.
      expect(String(profile?.['slowms'])).toBe('50');
    } finally {
      await db().command({ profile: 0 });
    }
  });

  it('stops a running operation with killOp, describing it first', async () => {
    await coll('slow').insertMany(Array.from({ length: 60 }, (_, i) => ({ _id: i })));
    const other = new MongoClient(server.getUri());
    await other.connect();
    try {
      // Awaited from the start: the query may fail before the assertion below is reached.
      const interrupted = expect(
        other.db('sw').collection('slow').find({ $where: 'sleep(100) || true' }).toArray(),
      ).rejects.toMatchObject({ code: 11601 });
      let opid: unknown;
      for (let i = 0; i < 50 && opid === undefined; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const [found] = await client
          .db('admin')
          .aggregate([{ $currentOp: { allUsers: true } }, { $match: { ns: 'sw.slow' } }])
          .toArray();
        opid = found?.['opid'];
      }
      expect(typeof opid).toBe('number');
      const { service } = writes();
      const shown = await preview(service, `db.killOp(${String(opid)})`);
      expect(shown.facts).toEqual([
        { fact: 'killsOp', name: `query on sw.slow (${String(opid)})` },
      ]);
      expect((await run(service, shown.previewId)).response.objects).toEqual([
        { kind: 'operation', name: String(opid), change: 'killed' },
      ]);
      await interrupted;
    } finally {
      await other.close();
    }
  });

  it('refuses dropping on a read-only connection before anything is sent', async () => {
    const { service } = writes({ readOnly: () => true });
    for (const statement of [
      'db.people.drop()',
      'db.dropDatabase()',
      'db.createCollection("x")',
      'db.killOp(1)',
    ]) {
      await expect(preview(service, statement)).rejects.toMatchObject({ code: 'READ_ONLY' });
    }
    expect(sent).toEqual([]);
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
