// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { Decimal128, Int32, Long, MongoClient, ObjectId, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcParsedRequest } from '@burrowly/shared';
import { AggregateService } from '../aggregate/aggregate-service';
import { BrowseService } from '../browse/browse-service';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import type { Logger } from '../logger';
import { startMongod } from '../test-mongod';
import { ScriptRunner, type ScriptRunnerOptions } from './script-runner';

/*
 * Script statements against a real mongod: each method's result and types,
 * options, time limits, cancellation, refusals, logging, and that nothing
 * but reads reaches the server.
 */

const CONNECTION_ID = '11111111-1111-4111-8111-111111111111';
const SECRET = 'ann@example.com';
const PEOPLE = 2_000;
/** A filter that takes about 1 ms per document, to make statements slow on purpose. */
const SLOW =
  '{ $expr: { $function: { body: "function () { sleep(1); return true; }", args: [], lang: "js" } } }';

/** Every command a read may send; anything else reaching the server fails the test. */
const READ_COMMANDS = new Set([
  'find',
  'getMore',
  'killCursors',
  'aggregate',
  'count',
  'distinct',
  'endSessions',
  'hello',
  'isMaster',
  'ping',
]);

let server: MongoMemoryServer;
let setup: MongoClient;
/** The client statements run on, with every command it sends recorded. */
let client: MongoClient;
const sent: { name: string; command: Document }[] = [];

beforeAll(async () => {
  server = await startMongod();
  setup = new MongoClient(server.getUri());
  await setup.connect();
  const people = setup.db('script').collection('people');
  await people.insertMany(
    Array.from({ length: PEOPLE }, (_, n) => ({
      n,
      city: n % 2 === 0 ? 'Oslo' : 'Paris',
      email: n === 7 ? SECRET : `user${n}@example.com`,
    })),
  );
  await people.createIndex({ n: 1 });
  await setup
    .db('script')
    .collection('types')
    .insertMany([
      { _id: new ObjectId('0123456789abcdef01234567'), v: new Int32(5) },
      { v: Long.fromString('9007199254740993') },
      { v: Decimal128.fromString('0.1') },
      { v: 'text' },
    ]);
  client = new MongoClient(server.getUri(), { monitorCommands: true });
  client.on('commandStarted', (event) =>
    sent.push({ name: event.commandName, command: event.command }),
  );
  await client.connect();
}, 180_000);

afterAll(async () => {
  await client?.close();
  await setup?.close();
  await server?.stop();
});

beforeEach(() => {
  sent.length = 0;
});

function runner(options: Partial<ScriptRunnerOptions> & { logger?: Logger } = {}) {
  const logger = options.logger ?? makeLogger();
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  return { operations, scripts: new ScriptRunner({ operations, logger, ...options }) };
}

function request(statement: string, collection = 'people'): IpcParsedRequest<'script:run'> {
  return {
    requestId: randomUUID(),
    connectionId: CONNECTION_ID,
    database: 'script',
    collection,
    statement,
  };
}

const run = (statement: string, options: Partial<ScriptRunnerOptions> = {}) =>
  runner(options).scripts.run(request(statement));

describe('ScriptRunner: collection reads', () => {
  it('findOne returns one document in canonical Extended JSON, or null', async () => {
    await expect(
      run('db.people.findOne({ n: { $gte: 10 } }, { _id: 0, n: 1 }, { sort: { n: -1 } })'),
    ).resolves.toEqual({
      kind: 'document',
      document: `{"n":{"$numberInt":"${PEOPLE - 1}"}}`,
      notices: [],
    });
    await expect(run('db.people.findOne({ n: -1 })')).resolves.toEqual({
      kind: 'document',
      document: null,
      notices: [],
    });
  });

  it('keeps every type of what it reads', async () => {
    const result = await run('db.types.findOne({ v: NumberLong("9007199254740993") }, { _id: 0 })');
    expect(result).toMatchObject({ document: '{"v":{"$numberLong":"9007199254740993"}}' });
  });

  it('counts with countDocuments, and with the deprecated count, which says so', async () => {
    await expect(run('db.people.countDocuments({ city: "Oslo" })')).resolves.toEqual({
      kind: 'value',
      value: `{"$numberInt":"${PEOPLE / 2}"}`,
      notices: [],
    });
    await expect(
      run('db.people.countDocuments({}, { skip: 10, limit: 5, hint: { n: 1 } })'),
    ).resolves.toMatchObject({ value: '{"$numberInt":"5"}' });
    await expect(run('db.people.count({ city: "Paris" })')).resolves.toEqual({
      kind: 'value',
      value: `{"$numberInt":"${PEOPLE / 2}"}`,
      notices: ['countIsDeprecated'],
    });
  });

  it('reads the estimated count from the collection’s metadata', async () => {
    await expect(run('db.people.estimatedDocumentCount({ comment: "est" })')).resolves.toEqual({
      kind: 'value',
      value: `{"$numberInt":"${PEOPLE}"}`,
      notices: [],
    });
    expect(sent.find((command) => command.name === 'count')?.command).toMatchObject({
      count: 'people',
      comment: 'est',
    });
  });

  it('lists distinct values with their types', async () => {
    await expect(run('db.people.distinct("city", { n: { $lt: 4 } })')).resolves.toEqual({
      kind: 'values',
      values: ['"Oslo"', '"Paris"'],
      truncated: false,
      notices: [],
    });
    const types = await run('db.types.distinct("v")');
    expect(types.kind === 'values' && types.values).toEqual(
      expect.arrayContaining([
        '{"$numberInt":"5"}',
        '{"$numberLong":"9007199254740993"}',
        '{"$numberDecimal":"0.1"}',
        '"text"',
      ]),
    );
  });

  it('stops a list at its size budget', async () => {
    const result = await run('db.people.distinct("email")', { listBudget: 1_000 });
    expect(result).toMatchObject({ kind: 'values', truncated: true });
    expect(result.kind === 'values' && result.values.length).toBeLessThan(PEOPLE);
  });

  it('reads a bare statement from the tab’s collection', async () => {
    await expect(
      runner().scripts.run(request('countDocuments({ n: 3 })', 'people')),
    ).resolves.toMatchObject({ value: '{"$numberInt":"1"}' });
  });

  it('passes read options to the server', async () => {
    // A standalone server is never sent a read preference, so only the others are seen here.
    await run(
      'db.people.countDocuments({}, { readConcern: { level: "local" }, comment: "c", readPreference: "secondaryPreferred" })',
    );
    const aggregate = sent.find((command) => command.name === 'aggregate')?.command;
    expect(aggregate).toMatchObject({ readConcern: { level: 'local' }, comment: 'c' });
  });
});

function browse(maxTimeMs?: number) {
  const logger = makeLogger();
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  return new BrowseService({
    sessions: { client: () => client },
    logger,
    operations,
    ...(maxTimeMs !== undefined && { maxTimeMs }),
  });
}

/** One page of a Script-mode find with options, as the renderer asks for it. */
async function findPage(script: string, page: { skip?: number; limit?: number } = {}) {
  const result = await browse().find({
    requestId: randomUUID(),
    connectionId: CONNECTION_ID,
    database: 'script',
    collection: 'people',
    sort: [['n', 1]],
    skip: page.skip ?? 0,
    limit: page.limit ?? 50,
    query: { filter: '', projection: '', script },
  });
  return result.documents.map((text) => JSON.parse(text) as Record<string, unknown>);
}

describe('find with cursor options', () => {
  it('reads the filter, projection and options from the statement', async () => {
    const documents = await findPage(
      'db.people.find({ n: { $lt: 3 } }, { _id: 0, n: 1 }).hint({ n: 1 }).comment("mine")',
    );
    expect(documents).toEqual([
      { n: { $numberInt: '0' } },
      { n: { $numberInt: '1' } },
      { n: { $numberInt: '2' } },
    ]);
    expect(sent.find((command) => command.name === 'find')?.command).toMatchObject({
      hint: { n: new Int32(1) },
      comment: 'mine',
    });
  });

  it('applies a collation, min and max, and returnKey', async () => {
    const collated = await findPage(
      'db.people.find({ city: "oslo" }, { _id: 0, city: 1 }).collation({ locale: "en", strength: 2 }).limit(1)',
      { limit: 1 },
    );
    expect(collated).toEqual([{ city: 'Oslo' }]);
    const bounded = await findPage(
      'db.people.find().hint({ n: 1 }).min({ n: 10 }).max({ n: 12 }).returnKey()',
    );
    expect(bounded).toEqual([{ n: { $numberInt: '10' } }, { n: { $numberInt: '11' } }]);
  });

  it('shows the record id when asked', async () => {
    const [first] = await findPage('db.people.find({ n: 0 }, { _id: 0, n: 1 }).showRecordId()');
    expect(first).toHaveProperty('$recordId');
  });

  it('leaves out options that only fit a cursor kept open', async () => {
    await findPage('db.people.find().batchSize(7).noCursorTimeout().tailable()', { limit: 2 });
    const find = sent.find((command) => command.name === 'find')?.command;
    expect(find).not.toHaveProperty('tailable');
    expect(find).not.toHaveProperty('noCursorTimeout');
    // The page sets its own batch size.
    expect(find?.['batchSize']).not.toBe(7);
  });

  it('keeps the page’s time limit as a ceiling', async () => {
    await browse(250).find({
      requestId: randomUUID(),
      connectionId: CONNECTION_ID,
      database: 'script',
      collection: 'people',
      sort: [],
      skip: 0,
      limit: 1,
      query: { filter: '', projection: '', script: 'db.people.find().maxTimeMS(600000)' },
    });
    expect(sent.find((command) => command.name === 'find')?.command['maxTimeMS']).toBe(250);
  });

  it('counts with the statement’s filter and options', async () => {
    const count = await browse().count({
      requestId: randomUUID(),
      connectionId: CONNECTION_ID,
      database: 'script',
      collection: 'people',
      type: 'collection',
      query: {
        filter: '',
        skip: 0,
        limit: 0,
        script: 'db.people.find({ city: "paris" }).collation({ locale: "en", strength: 2 })',
      },
    });
    expect(count).toEqual({ count: PEOPLE / 2, estimated: false });
  });

  it('refuses a statement that is not a find reading pages', async () => {
    await expect(findPage('db.people.find().count()')).rejects.toMatchObject({
      code: 'INVALID_QUERY',
    });
    await expect(findPage('db.people.countDocuments()')).rejects.toMatchObject({
      code: 'INVALID_QUERY',
    });
  });
});

describe('ScriptRunner: find chain endings', () => {
  it('count() ignores skip and limit; size() and itcount() apply them', async () => {
    const chain = 'db.people.find({ city: "Oslo" }).skip(10).limit(5)';
    await expect(run(`${chain}.count()`)).resolves.toEqual({
      kind: 'value',
      value: `{"$numberInt":"${PEOPLE / 2}"}`,
      notices: ['countIsDeprecated'],
    });
    await expect(run(`${chain}.count(true)`)).resolves.toMatchObject({
      value: '{"$numberInt":"5"}',
    });
    await expect(run(`${chain}.size()`)).resolves.toEqual({
      kind: 'value',
      value: '{"$numberInt":"5"}',
      notices: [],
    });
    await expect(run(`${chain}.itcount()`)).resolves.toMatchObject({
      value: '{"$numberInt":"5"}',
    });
  });

  it('counts with the chain’s collation and hint', async () => {
    await expect(
      run(
        'db.people.find({ city: "oslo" }).collation({ locale: "en", strength: 2 }).hint({ _id: 1 }).size()',
      ),
    ).resolves.toMatchObject({ value: `{"$numberInt":"${PEOPLE / 2}"}` });
  });
});

function aggregates(runMaxTimeMs?: number) {
  const logger = makeLogger();
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  return new AggregateService({
    operations,
    logger,
    ...(runMaxTimeMs !== undefined && { runMaxTimeMs }),
  });
}

/** One page of a Script-mode aggregate, as the renderer asks for it. */
async function aggregatePage(script: string, page: { skip?: number; limit?: number } = {}) {
  const result = await aggregates().run({
    requestId: randomUUID(),
    connectionId: CONNECTION_ID,
    database: 'script',
    collection: 'people',
    pipeline: '[]',
    script,
    skip: page.skip ?? 0,
    limit: page.limit ?? 50,
  });
  return result.documents.map((text) => JSON.parse(text) as Record<string, unknown>);
}

describe('aggregate and db.aggregate', () => {
  it('pages the statement’s pipeline on the collection it names, with its options', async () => {
    const documents = await aggregatePage(
      'db.types.aggregate([{ $match: { v: "TEXT" } }, { $project: { _id: 0, v: 1 } }], { collation: { locale: "en", strength: 2 }, comment: "agg" })',
    );
    expect(documents).toEqual([{ v: 'text' }]);
    expect(sent.find((command) => command.name === 'aggregate')?.command).toMatchObject({
      aggregate: 'types',
      collation: { locale: 'en', strength: new Int32(2) },
      comment: 'agg',
    });
  });

  it('pages a pipeline a page at a time', async () => {
    const script = 'db.people.aggregate([{ $sort: { n: 1 } }, { $project: { _id: 0, n: 1 } }])';
    const second = await aggregatePage(script, { skip: 2, limit: 2 });
    expect(second).toEqual([{ n: { $numberInt: '2' } }, { n: { $numberInt: '3' } }]);
  });

  it('runs db.aggregate on the database, and $currentOp on admin', async () => {
    await expect(
      aggregatePage('db.aggregate([{ $documents: [{ a: 1 }, { a: 2 }] }, { $match: { a: 2 } }])'),
    ).resolves.toEqual([{ a: { $numberInt: '2' } }]);
    const operations = await aggregatePage(
      'db.aggregate([{ $currentOp: { idleConnections: true } }, { $limit: 1 }])',
    );
    expect(operations).toHaveLength(1);
    const currentOp = sent.find((command) =>
      JSON.stringify(command.command['pipeline']).includes('$currentOp'),
    );
    expect(currentOp?.command).toMatchObject({
      aggregate: 1,
      $db: 'admin',
    });
  });

  it('counts the output of the statement’s pipeline', async () => {
    const count = await aggregates().count({
      requestId: randomUUID(),
      connectionId: CONNECTION_ID,
      database: 'script',
      collection: 'people',
      pipeline: '[]',
      script: 'db.people.aggregate([{ $match: { city: "Oslo" } }])',
    });
    expect(count).toEqual({ count: PEOPLE / 2 });
  });

  it('refuses a pipeline that writes, sending nothing', async () => {
    await expect(
      aggregatePage('db.people.aggregate([{ $match: {} }, { $out: "copy" }])'),
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' });
    await expect(
      aggregatePage('db.aggregate([{ $documents: [] }, { $merge: { into: "copy" } }])'),
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' });
    expect(sent).toEqual([]);
  });

  it('keeps the run’s time limit as a ceiling', async () => {
    await aggregates(300).run({
      requestId: randomUUID(),
      connectionId: CONNECTION_ID,
      database: 'script',
      collection: 'people',
      pipeline: '[]',
      script: 'db.people.aggregate([], { maxTimeMS: 600000 })',
      skip: 0,
      limit: 1,
    });
    expect(sent.find((command) => command.name === 'aggregate')?.command['maxTimeMS']).toBe(300);
  });

  it('counts with itcount() through script:run', async () => {
    await expect(
      run('db.people.aggregate([{ $match: { n: { $lt: 7 } } }]).itcount()'),
    ).resolves.toEqual({ kind: 'value', value: '{"$numberInt":"7"}', notices: [] });
    await expect(
      run('db.aggregate([{ $documents: [{}, {}, {}] }]).itcount()'),
    ).resolves.toMatchObject({ value: '{"$numberInt":"3"}' });
  });
});

describe('ScriptRunner: limits and errors', () => {
  it('stops at the time limit, even when the statement asks for more', async () => {
    await expect(
      run(`db.people.countDocuments(${SLOW}, { maxTimeMS: 600000 })`, { maxTimeMs: 200 }),
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(sent.find((command) => command.name === 'aggregate')?.command['maxTimeMS']).toBe(200);
  });

  it('takes a shorter time limit from the statement', async () => {
    await run('db.people.countDocuments({}, { maxTimeMS: 1234 })');
    expect(sent.find((command) => command.name === 'aggregate')?.command['maxTimeMS']).toBe(1234);
  });

  it('is cancelled through the shared cancel registry', async () => {
    const { operations, scripts } = runner();
    const slow = request(`db.people.countDocuments(${SLOW})`);
    const running = scripts.run(slow);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(operations.cancel(slow.requestId)).toEqual({ cancelled: true });
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('gives a position, never the text, for a statement that does not parse', async () => {
    await expect(run(`db.people.findOne({ email: "${SECRET}" `)).rejects.toMatchObject({
      code: 'INVALID_QUERY',
      message: expect.stringMatching(/line 1, column \d+/) as string,
    });
    await expect(run(`db.people.findOne({ email: "${SECRET}" `)).rejects.not.toMatchObject({
      message: expect.stringContaining(SECRET) as string,
    });
  });

  it('shows what the server refuses as a query error', async () => {
    await expect(
      run('db.people.countDocuments({}, { hint: "no_such_index" })'),
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' });
  });

  it('refuses methods it cannot run yet, sending nothing', async () => {
    await expect(run('db.people.getIndexes()')).rejects.toMatchObject({ code: 'INVALID_QUERY' });
    expect(sent).toEqual([]);
  });

  it('never logs statements, values or server messages', async () => {
    const logger = makeLogger();
    const { scripts } = runner({ logger });
    await scripts.run(request(`db.people.findOne({ email: "${SECRET}" })`));
    await scripts
      .run(request(`db.people.countDocuments({ email: "${SECRET}" }, { hint: "nope_${SECRET}" })`))
      .catch(() => undefined);
    const logged = JSON.stringify(
      [logger.debug, logger.info, logger.warn, logger.error].flatMap(
        (method) => vi.mocked(method).mock.calls,
      ),
    );
    expect(logged).toContain('"operation":"findOne"');
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain('email');
  });
});

describe('ScriptRunner: only reads', () => {
  it('sends nothing but read commands, whatever it runs', async () => {
    const statements = [
      'db.people.findOne({ n: 1 }, {}, { sort: { n: 1 }, hint: { n: 1 }, comment: "x" })',
      'db.people.countDocuments({ city: "Oslo" }, { skip: 1, limit: 2 })',
      'db.people.count({})',
      'db.people.estimatedDocumentCount()',
      'db.people.distinct("city", {}, { collation: { locale: "fr" } })',
      'findOne()',
      'db.people.find({ n: 1 }).collation({ locale: "fr" }).count()',
      'db.people.find().skip(1).limit(2).size()',
      'db.people.find().itcount()',
    ];
    for (const statement of statements) await run(statement);
    await findPage('db.people.find({ n: 1 }).hint({ n: 1 }).readConcern("local").allowDiskUse()');
    await aggregatePage(
      'db.people.aggregate([{ $group: { _id: "$city" } }], { allowDiskUse: true })',
    );
    await aggregatePage('db.aggregate([{ $documents: [{ a: 1 }] }])');
    await run('db.people.aggregate([]).itcount()');
    expect(sent.length).toBeGreaterThan(0);
    for (const { name, command } of sent) {
      expect(READ_COMMANDS).toContain(name);
      expect(JSON.stringify(command)).not.toMatch(/"\$(out|merge)"/);
    }
  });
});
