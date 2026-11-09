// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { Decimal128, Int32, Long, MongoClient, ObjectId, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseCanonical, readExplain } from '@burrowly/core';
import type { IpcParsedRequest, ScriptRunResponse } from '@burrowly/shared';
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
  'listIndexes',
  'listCollections',
  'collStats',
  'dbStats',
  'buildInfo',
  'serverStatus',
  'hostInfo',
  'usersInfo',
  'rolesInfo',
  'connectionStatus',
  'getParameter',
  'explain',
  // Only ever { profile: -1 }, which reads the level; checked below.
  'profile',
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
  await setup.db('script').createCollection('capped', { capped: true, size: 4096 });
  // A user with SCRAM credentials, which must never reach the renderer.
  await setup.db('script').command({
    createUser: 'ann',
    pwd: 'correct horse battery staple',
    roles: [{ role: 'read', db: 'script' }],
    customData: { team: 'blue' },
  });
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

  it('never runs a write method, sending nothing: writes go through a preview', async () => {
    for (const statement of [
      'db.people.insertOne({ a: 1 })',
      'db.people.deleteMany({})',
      'db.people.insert({ a: 1 })',
      'db.people.drop()',
      'db.people.createIndex({ a: 1 })',
      'db.dropDatabase()',
      'db.killOp(1)',
    ]) {
      await expect(run(statement)).rejects.toMatchObject({
        code: 'INVALID_QUERY',
        message: expect.stringContaining('preview') as string,
      });
    }
    expect(sent).toEqual([]);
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

const parse = (text: string | null | undefined) =>
  text ? (JSON.parse(text) as Record<string, unknown>) : null;

describe('collection information', () => {
  it('lists indexes and their keys', async () => {
    const indexes = await run('db.people.getIndexes()');
    expect(indexes.kind === 'documents' && indexes.documents.map(parse)).toEqual([
      expect.objectContaining({ name: '_id_' }),
      expect.objectContaining({ name: 'n_1' }),
    ]);
    const keys = await run('db.people.getIndexKeys()');
    expect(keys.kind === 'documents' && keys.documents.map(parse)).toEqual([
      { _id: { $numberInt: '1' } },
      { n: { $numberInt: '1' } },
    ]);
  });

  it('gives statistics and sizes', async () => {
    const stats = await run('db.people.stats({ scale: 1 })');
    expect(stats.kind === 'document' && parse(stats.document)).toMatchObject({
      ns: 'script.people',
      count: { $numberInt: String(PEOPLE) },
    });
    expect(stats.kind === 'document' && parse(stats.document)).not.toHaveProperty('indexDetails');
    for (const method of ['dataSize', 'storageSize', 'totalIndexSize', 'totalSize']) {
      const size = await run(`db.people.${method}()`);
      expect(
        size.kind === 'value' && Number(Object.values(parse(size.value) ?? {})[0]),
      ).toBeGreaterThan(0);
    }
  });

  it('says whether a collection is capped', async () => {
    await expect(run('db.people.isCapped()')).resolves.toMatchObject({ value: 'false' });
    await expect(run('db.capped.isCapped()')).resolves.toMatchObject({ value: 'true' });
  });

  it('gives latency statistics', async () => {
    const latency = await run('db.people.latencyStats({ histograms: true })');
    expect(latency.kind === 'documents' && parse(latency.documents[0])).toHaveProperty(
      'latencyStats',
    );
  });

  it('says a collection that is not sharded has no shard distribution', async () => {
    await expect(run('db.people.getShardDistribution()')).rejects.toMatchObject({
      code: 'INVALID_QUERY',
      message: 'This collection is not sharded.',
    });
  });

  it('passes on the server’s refusal to list search indexes outside Atlas', async () => {
    await expect(run('db.people.getSearchIndexes()')).rejects.toHaveProperty('code');
  });
});

describe('database information', () => {
  it('lists collection names and infos', async () => {
    const names = await run('db.getCollectionNames()');
    expect(names.kind === 'values' && names.values).toEqual(['"capped"', '"people"', '"types"']);
    const infos = await run('db.getCollectionInfos({ name: "capped" })');
    expect(infos.kind === 'documents' && parse(infos.documents[0])).toMatchObject({
      name: 'capped',
      options: { capped: true },
    });
  });

  it('gives database statistics, the version, server status, host and profiler', async () => {
    const stats = await run('db.stats(1024)');
    expect(stats.kind === 'document' && parse(stats.document)).toMatchObject({ db: 'script' });
    const version = await run('db.version()');
    expect(version.kind === 'value' && version.value).toMatch(/^"\d+\.\d+/);
    const status = await run('db.serverStatus({ repl: 0, metrics: 0 })');
    const statusDocument = status.kind === 'document' ? parse(status.document) : null;
    expect(statusDocument).toHaveProperty('uptime');
    expect(statusDocument).not.toHaveProperty('metrics');
    const host = await run('db.hostInfo()');
    expect(host.kind === 'document' && parse(host.document)).toHaveProperty('system');
    const profiling = await run('db.getProfilingStatus()');
    expect(profiling.kind === 'document' && parse(profiling.document)).toMatchObject({
      was: { $numberInt: '0' },
    });
  });

  it('lists current operations, filtered as the shell does', async () => {
    const all = await run('db.currentOp(true)');
    expect(all.kind === 'documents' && all.documents.length).toBeGreaterThan(0);
    const none = await run('db.currentOp({ ns: "script.nothing_runs_here" })');
    expect(none).toMatchObject({ kind: 'documents', documents: [] });
    const currentOp = sent.find((command) =>
      JSON.stringify(command.command['pipeline']).includes('$currentOp'),
    );
    expect(currentOp?.command['$db']).toBe('admin');
  });
});

describe('users and roles', () => {
  /**
   * Anything that would give away a password. The mechanism names
   * (`SCRAM-SHA-256`) are not secret and may show.
   */
  const SECRETS = /credentials|storedKey|serverKey|salt|iterationCount|correct horse/i;

  it('lists users and one user without credentials, never asking for them', async () => {
    const users = await run('db.getUsers({ showCustomData: true })');
    expect(users.kind === 'documents' && users.documents.map(parse)).toEqual([
      expect.objectContaining({ user: 'ann', customData: { team: 'blue' } }),
    ]);
    const user = await run('db.getUser("ann", { showPrivileges: true })');
    expect(user.kind === 'document' && parse(user.document)).toMatchObject({ user: 'ann' });
    await expect(run('db.getUser("nobody")')).resolves.toMatchObject({ document: null });
    expect(JSON.stringify([users, user])).not.toMatch(SECRETS);
    for (const { name, command } of sent.filter((entry) => entry.name === 'usersInfo')) {
      expect(name).toBe('usersInfo');
      expect(command).not.toHaveProperty('showCredentials');
    }
  });

  it('refuses showCredentials before anything is sent', async () => {
    await expect(run('db.getUsers({ showCredentials: true })')).rejects.toMatchObject({
      code: 'INVALID_QUERY',
    });
    await expect(
      run('db.runCommand({ usersInfo: 1, showCredentials: true })'),
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' });
    expect(sent).toEqual([]);
  });

  it('lists roles and one role', async () => {
    const roles = await run('db.getRoles({ showBuiltinRoles: true })');
    expect(roles.kind === 'documents' && roles.documents.length).toBeGreaterThan(0);
    const role = await run('db.getRole("read", { showPrivileges: true })');
    expect(role.kind === 'document' && parse(role.document)).toMatchObject({ role: 'read' });
  });

  it('never logs users, roles, server status or operations', async () => {
    const logger = makeLogger();
    const { scripts } = runner({ logger });
    for (const statement of [
      'db.getUsers({ showCustomData: true })',
      'db.serverStatus()',
      'db.hostInfo()',
      'db.currentOp(true)',
      'db.runCommand({ dropDatabase: 1 })',
    ]) {
      await scripts.run(request(statement)).catch(() => undefined);
    }
    const logged = JSON.stringify(
      [logger.debug, logger.info, logger.warn, logger.error].flatMap(
        (method) => vi.mocked(method).mock.calls,
      ),
    );
    expect(logged).not.toMatch(/ann|blue|uptime|hostname|dropDatabase/);
  });
});

describe('runCommand and adminCommand', () => {
  it('runs read-only commands on the database, or on admin', async () => {
    await expect(run('db.runCommand({ ping: 1 })')).resolves.toMatchObject({
      kind: 'document',
      document: expect.stringContaining('"ok"') as string,
    });
    const stats = await run('db.runCommand({ collStats: "people", scale: 1024 })');
    expect(stats.kind === 'document' && parse(stats.document)).toMatchObject({
      ns: 'script.people',
    });
    expect(stats.kind === 'document' && stats.document).not.toContain('$clusterTime');
    await run('db.adminCommand("buildInfo")');
    expect(sent.find((command) => command.name === 'buildInfo')?.command['$db']).toBe('admin');
    const explained = await run(
      'db.runCommand({ explain: { find: "people", filter: { n: 3 } }, verbosity: "executionStats" })',
    );
    expect(explained.kind === 'document' && parse(explained.document)).toHaveProperty(
      'executionStats',
    );
  });

  it('refuses any other command before anything is sent, pointing to the Shell', async () => {
    for (const statement of [
      'db.runCommand({ drop: "people" })',
      'db.adminCommand({ shutdown: 1 })',
      'db.runCommand({ ping: 1, writeConcern: { w: 1 } })',
      'db.runCommand({ explain: { aggregate: "people", pipeline: [{ $out: "x" }], cursor: {} } })',
      'db.runCommand("dropDatabase")',
    ]) {
      await expect(run(statement)).rejects.toMatchObject({
        code: 'INVALID_QUERY',
        message: expect.stringContaining('Shell') as string,
      });
    }
    expect(sent).toEqual([]);
    expect(await setup.db('script').collection('people').countDocuments()).toBe(PEOPLE);
  });

  it('keeps the time limit as a ceiling', async () => {
    await run('db.runCommand({ dbStats: 1, maxTimeMS: 600000 })', { maxTimeMs: 1234 });
    expect(Number(sent.find((command) => command.name === 'dbStats')?.command['maxTimeMS'])).toBe(
      1234,
    );
  });
});

/** A real explain's summary, as the viewer reads it. */
function summaryOf(result: ScriptRunResponse) {
  if (result.kind !== 'explain') throw new Error(`not an explain: ${result.kind}`);
  return readExplain(parseCanonical(result.plan));
}

describe('explain', () => {
  it('explains a find’s plan, with the index it uses', async () => {
    const result = await run('db.people.find({ n: { $lt: 5 } }).hint({ n: 1 }).explain()');
    expect(result).toMatchObject({ kind: 'explain', verbosity: 'queryPlanner' });
    const summary = summaryOf(result);
    expect(summary.namespace).toBe('script.people');
    expect(JSON.stringify(summary.root)).toContain('n_1');
    expect(summary.findings.some(({ kind }) => kind === 'collectionScan')).toBe(false);
    expect(summary.totals).toEqual({});
  });

  it('gives execution statistics and flags a collection scan', async () => {
    const summary = summaryOf(
      await run('db.people.explain("executionStats").find({ city: "Oslo" })'),
    );
    expect(summary.totals).toMatchObject({
      nReturned: PEOPLE / 2,
      totalDocsExamined: PEOPLE,
    });
    expect(summary.findings.some(({ kind }) => kind === 'collectionScan')).toBe(true);
  });

  it('explains a pipeline through aggregateRead, with its later stages', async () => {
    const summary = summaryOf(
      await run(
        'db.people.aggregate([{ $match: { n: { $lt: 100 } } }, { $group: { _id: "$city", n: { $sum: 1 } } }]).explain("executionStats")',
      ),
    );
    expect(summary.root).not.toBeNull();
    expect(summary.totals.nReturned ?? summary.root?.children.length).toBeGreaterThan(0);
    expect(sent.find((command) => command.name === 'explain')?.command['explain']).toMatchObject({
      aggregate: 'people',
    });
  });

  it('explains count and distinct, and a find ending in size()', async () => {
    for (const statement of [
      'db.people.explain().count({ n: { $gte: 10 } })',
      'db.people.explain("executionStats").distinct("city", { n: { $lt: 10 } })',
      'db.people.explain().find({ n: 1 }).skip(1).limit(2).size()',
    ]) {
      const summary = summaryOf(await run(statement));
      expect(summary.root).not.toBeNull();
    }
    const counted = sent.filter((command) => command.name === 'explain').at(-1)?.command;
    expect(counted?.['explain']).toMatchObject({ count: 'people', skip: 1, limit: 2 });
  });

  it('keeps the time limit as a ceiling', async () => {
    await run('db.people.explain("executionStats").count({}, { maxTimeMS: 600000 })', {
      maxTimeMs: 4321,
    });
    expect(sent.find((command) => command.name === 'explain')?.command['maxTimeMS']).toBe(4321);
  });

  it('refuses to explain a pipeline that writes, sending nothing', async () => {
    await expect(
      run('db.people.aggregate([{ $match: {} }, { $out: "copy" }]).explain("executionStats")'),
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' });
    expect(sent).toEqual([]);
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
    await expect(run('db.people.watch()')).rejects.toMatchObject({ code: 'INVALID_QUERY' });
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
    for (const statement of [
      'db.people.getIndexes()',
      'db.people.getIndexKeys()',
      'db.people.stats()',
      'db.people.totalSize()',
      'db.people.isCapped()',
      'db.people.latencyStats()',
      'db.getCollectionNames()',
      'db.getCollectionInfos()',
      'db.stats()',
      'db.version()',
      'db.serverStatus()',
      'db.hostInfo()',
      'db.getProfilingStatus()',
      'db.currentOp()',
      'db.getUsers()',
      'db.getUser("ann")',
      'db.getRoles()',
      'db.getRole("read")',
      'db.runCommand({ connectionStatus: 1 })',
      'db.adminCommand({ getParameter: 1, featureCompatibilityVersion: 1 })',
      'db.runCommand({ listIndexes: "people" })',
      'db.runCommand({ explain: { count: "people", query: {} } })',
      'db.people.find({ n: 1 }).explain("allPlansExecution")',
      'db.people.aggregate([{ $sort: { n: 1 } }]).explain("executionStats")',
      'db.people.explain("executionStats").distinct("city")',
    ]) {
      await run(statement);
    }
    expect(sent.length).toBeGreaterThan(0);
    for (const { name, command } of sent) {
      expect(READ_COMMANDS).toContain(name);
      // The profiler is only ever read.
      if (name === 'profile') expect(command['profile']).toBe(-1);
      expect(JSON.stringify(command)).not.toMatch(/"\$(out|merge)"/);
    }
  });
});
