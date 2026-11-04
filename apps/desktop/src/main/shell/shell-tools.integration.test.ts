// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { MongoClient, type Document } from 'mongodb';
import type { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShellEvaluateResponse } from '@burrowly/shared';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { WriteService, type WriteServiceOptions } from '../edit/write-service';
import { WatchService } from '../script/watch-service';
import { startMongod, startReplSet } from '../test-mongod';
import { PasswordGate } from './password-gate';
import { ShellService } from './shell-service';
import { startEngineHost } from './test-engine-child';

/*
 * The shell's tools end to end, on a replica set: explain, bulk builders,
 * the rs and sh helpers, help, change streams and sessions with
 * transactions. The real engine, ShellService, WriteService and
 * WatchService, with every command the client sends recorded.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000044';

let replSet: MongoMemoryReplSet;
let standalone: MongoMemoryServer;
let setup: MongoClient;
let client: MongoClient;
let standaloneClient: MongoClient;
const sent: { name: string; command: Document }[] = [];
const db = () => setup.db('tools');
const items = () => db().collection<Document & { _id: number }>('items');

beforeAll(async () => {
  [replSet, standalone] = await Promise.all([
    startReplSet({ replSet: { count: 1 } }),
    startMongod(),
  ]);
  setup = new MongoClient(replSet.getUri());
  await setup.connect();
  client = new MongoClient(replSet.getUri(), { monitorCommands: true });
  client.on('commandStarted', (event) =>
    sent.push({ name: event.commandName, command: event.command }),
  );
  await client.connect();
  standaloneClient = new MongoClient(standalone.getUri());
  await standaloneClient.connect();
}, 120_000);

afterAll(async () => {
  await Promise.all([client?.close(), setup?.close(), standaloneClient?.close()]);
  await Promise.all([replSet?.stop(), standalone?.stop()]);
});

beforeEach(async () => {
  await db().dropDatabase();
  await items().insertMany(Array.from({ length: 10 }, (_, n) => ({ _id: n, n, group: n % 2 })));
  sent.length = 0;
});

async function openShell(options: { on?: MongoClient } = {}) {
  const on = options.on ?? client;
  const logger = makeLogger();
  const profiles = {
    profile: vi.fn(() => Promise.resolve({ readOnly: false })),
  } as unknown as WriteServiceOptions['profiles'];
  const operations = new ReadOperations({ sessions: { client: () => on }, logger });
  const writes = new WriteService({ profiles, operations, logger });
  const watches = new WatchService({
    sessions: { client: () => on },
    logger,
    send: () => undefined,
  });
  const printed: string[] = [];
  const service = new ShellService({
    passwordGate: new PasswordGate(),
    client: () => on,
    readOnly: () => Promise.resolve(false),
    startProcess: ({ onEnded }) => startEngineHost(logger, onEnded),
    history: { record: () => Promise.resolve(), forget: () => Promise.resolve() },
    writes,
    watches,
    sendOutput: ({ lines }) => printed.push(...lines),
    sendStatus: () => undefined,
    askPassword: () => Promise.resolve(undefined),
    sendConfirm: (request) =>
      setTimeout(() => service.answerConfirm({ ...request, confirmed: true }), 0),
    logger,
  });
  const { shellId } = await service.open({ connectionId: CONNECTION_ID, database: 'tools' });
  const run = (code: string): Promise<ShellEvaluateResponse> =>
    service.evaluate({ shellId, evaluationId: randomUUID(), code });
  return { run, printed, service, shellId, watches };
}

/** The value an input showed, read back from Extended JSON (or its text). */
function shown({ outcome }: ShellEvaluateResponse): unknown {
  if (outcome.kind !== 'value') throw new Error(`Expected a value, got ${JSON.stringify(outcome)}`);
  return outcome.display.type === 'text' ? outcome.display.text : JSON.parse(outcome.display.ejson);
}

const int = (value: number) => ({ $numberInt: String(value) });

describe('explain', () => {
  it('explains finds, aggregates, counts and distincts, shown as plans', async () => {
    const { run } = await openShell();
    const find = await run('db.items.find({ group: 1 }).sort({ n: -1 }).limit(2).explain()');
    expect(find.outcome).toMatchObject({
      kind: 'value',
      display: { type: 'data', shape: 'document', explain: 'queryPlanner' },
    });
    expect(JSON.stringify(shown(find))).toContain('"winningPlan"');

    const stats = await run('db.items.explain("executionStats").find({ group: 1 })');
    expect(stats.outcome).toMatchObject({ display: { explain: 'executionStats' } });
    expect(shown(stats)).toMatchObject({ executionStats: { nReturned: int(5) } });

    for (const code of [
      'db.items.aggregate([{ $match: { group: 0 } }]).explain(true)',
      'db.items.explain().count({ group: 0 })',
      'db.items.explain().distinct("n", { group: 0 })',
    ]) {
      expect((await run(code)).outcome, code).toMatchObject({
        display: { explain: expect.any(String) as string },
      });
    }
    // Every one went out as an explain command, never as the read itself.
    expect(sent.filter(({ name }) => name === 'explain')).toHaveLength(5);
    expect(sent.some(({ name }) => ['find', 'aggregate', 'count', 'distinct'].includes(name))).toBe(
      false,
    );
    // A plan is a document user code can read.
    expect(shown(await run('db.items.find().explain().queryPlanner.namespace'))).toBe(
      'tools.items',
    );
  });

  it('refuses to explain a pipeline that writes', async () => {
    const { run } = await openShell();
    expect((await run('db.items.aggregate([{ $out: "copy" }]).explain()')).outcome).toMatchObject({
      kind: 'error',
    });
    expect(sent.some(({ name }) => name === 'explain' || name === 'aggregate')).toBe(false);
  });
});

describe('bulk builders', () => {
  it('sends the writes collected as one bulkWrite, ordered or not', async () => {
    const { run } = await openShell();
    const result = await run(`
      const bulk = db.items.initializeOrderedBulkOp();
      bulk.insert({ _id: 100 });
      bulk.find({ _id: 1 }).updateOne({ $set: { changed: true } });
      bulk.find({ _id: 200 }).upsert().replaceOne({ upserted: true });
      bulk.find({ group: 0 }).delete();
      bulk.execute()`);
    expect(shown(result)).toMatchObject({
      acknowledged: true,
      insertedCount: int(1),
      matchedCount: int(1),
      modifiedCount: int(1),
      deletedCount: int(5),
      upsertedCount: int(1),
    });
    // One bulkWrite: the driver sends a command for each run of the same kind.
    expect(
      sent.map(({ name }) => name).filter((name) => ['insert', 'update', 'delete'].includes(name)),
    ).toEqual(['insert', 'update', 'delete']);
    expect(await items().countDocuments({ group: 0 })).toBe(0);
    expect(await items().findOne({ _id: 200 })).toEqual({
      _id: 200,
      upserted: true,
    });

    // Unordered goes on past an error, saying how far it got.
    const unordered = await run(`
      const more = db.items.initializeUnorderedBulkOp();
      more.insert({ _id: 1 }); more.insert({ _id: 300 });
      more.execute()`);
    expect(unordered.outcome).toMatchObject({ kind: 'error' });
    expect(await items().findOne({ _id: 300 })).toEqual({ _id: 300 });
    expect((await run('bulk.execute()')).outcome).toMatchObject({
      kind: 'error',
      error: { message: expect.stringContaining('has run already') as string },
    });
  });
});

describe('rs, sh and help', () => {
  it('reads the replica set, and refuses what would change it', async () => {
    const { run, printed } = await openShell();
    expect(shown(await run('rs.status().members.length'))).toEqual(int(1));
    expect(shown(await run('rs.conf()._id'))).toEqual(expect.any(String) as string);
    await run('rs.printReplicationInfo()');
    expect(printed.some((line) => line.startsWith('configured oplog size: '))).toBe(true);
    expect(printed.some((line) => line.startsWith('log length start to end: '))).toBe(true);
    sent.length = 0;
    expect((await run('rs.add("other:27017")')).outcome).toMatchObject({
      kind: 'error',
      error: { message: expect.stringContaining('rs.add() changes the deployment') as string },
    });
    expect((await run('sh.status()')).outcome).toMatchObject({ kind: 'error' });
    expect(sent.some(({ name }) => name.startsWith('replSetReconfig'))).toBe(false);
  });

  it('shows help for the shell, an object, and one method', async () => {
    const { run } = await openShell();
    expect(shown(await run('help'))).toMatch(/^The shell\n {2}use <database>/);
    expect(shown(await run('db.help()'))).toMatch(/^Database methods/);
    expect(shown(await run('db.items.help()'))).toMatch(/^Collection methods/);
    expect(shown(await run('db.items.find().help()'))).toMatch(/^Cursor methods/);
    expect(shown(await run('db.items.find.help()'))).toBe(
      'Collection methods (db.<collection>.…)\n  find(filter?, projection?, options?)  A cursor over the documents the filter selects.',
    );
    expect(shown(await run('rs.add.help()'))).toMatch(/Burrowly’s shell does not run it/);
    // Help is the prelude's: nothing went to the server.
    expect(sent).toEqual([]);
  });
});

describe('change streams', () => {
  it('waits for an event with next(), and tryNext() returns null when there is none', async () => {
    const { run } = await openShell();
    const insert = setTimeout(() => void items().insertOne({ _id: 50 }), 500);
    const event = await run(`
      const stream = db.items.watch([{ $match: { operationType: "insert" } }]);
      const first = stream.next();
      [first.operationType, first.documentKey._id, stream.tryNext()]`);
    clearTimeout(insert);
    expect(shown(event)).toEqual(['insert', int(50), null]);
    // Each read carries the shell's comment, so Stop finds it.
    const opened = sent.find(
      ({ name, command }) =>
        name === 'aggregate' &&
        (command['pipeline'] as Document[])[0]?.['$changeStream'] !== undefined,
    );
    expect(opened?.command['comment']).toMatch(/^burrowly-shell:/);
  });

  it('closes a stream when its input ends, and when it is closed', async () => {
    const { run, watches } = await openShell();
    await run('var kept = db.watch(); kept.tryNext()');
    expect(watches.openCount).toBe(0);
    expect((await run('kept.tryNext()')).outcome).toMatchObject({
      kind: 'error',
      error: { message: expect.stringContaining('closed') as string },
    });
    expect(
      shown(await run('const s = db.items.watch(); s.tryNext(); s.close(); s.isClosed()')),
    ).toBe(true);
    expect(watches.openCount).toBe(0);
  });

  it('says a standalone server has no change streams', async () => {
    const { run } = await openShell({ on: standaloneClient });
    expect((await run('db.items.watch().tryNext()')).outcome).toMatchObject({
      kind: 'error',
      error: { message: expect.stringContaining('replica set') as string },
    });
  });
});

describe('sessions and transactions', () => {
  it('commits a transaction’s writes together, and aborts them', async () => {
    const { run } = await openShell();
    await run(`
      var session = db.getMongo().startSession();
      var items = session.getDatabase("tools").items;
      session.startTransaction({ readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
      items.insertOne({ _id: 20 });
      items.updateOne({ _id: 1 }, { $set: { inTransaction: true } })`);
    // Not visible outside the transaction until it commits; visible inside it.
    expect(await items().findOne({ _id: 20 })).toBeNull();
    expect(shown(await run('items.countDocuments({ _id: 20 })'))).toEqual(int(1));
    await run('session.commitTransaction()');
    expect(await items().findOne({ _id: 20 })).toEqual({ _id: 20 });
    expect(sent.some(({ name }) => name === 'commitTransaction')).toBe(true);

    await run(
      'session.startTransaction(); items.deleteOne({ _id: 20 }); session.abortTransaction()',
    );
    expect(await items().findOne({ _id: 20 })).toEqual({ _id: 20 });
    await run('session.endSession()');
    expect((await run('items.findOne()')).outcome).toMatchObject({
      kind: 'error',
      error: { message: expect.stringContaining('session has ended') as string },
    });
  });

  it('runs withTransaction: commits, or aborts when the function throws', async () => {
    const { run } = await openShell();
    expect(
      shown(
        await run(`
          const s = db.getMongo().startSession();
          s.withTransaction((session) => {
            session.getDatabase("tools").items.insertOne({ _id: 30 });
            return "done";
          })`),
      ),
    ).toBe('done');
    expect(await items().findOne({ _id: 30 })).toEqual({ _id: 30 });
    const failed = await run(`
      const t = db.getMongo().startSession();
      t.withTransaction((session) => {
        session.getDatabase("tools").items.insertOne({ _id: 31 });
        throw new Error("changed my mind");
      })`);
    expect(failed.outcome).toMatchObject({ kind: 'error', error: { message: 'changed my mind' } });
    expect(await items().findOne({ _id: 31 })).toBeNull();
    expect(sent.some(({ name }) => name === 'abortTransaction')).toBe(true);
  });

  it('refuses writes a transaction cannot hold, and options it does not take', async () => {
    const { run } = await openShell();
    const refused = await run(
      'const s = db.getMongo().startSession(); s.getDatabase("tools").items.createIndex({ n: 1 })',
    );
    expect(refused.outcome).toMatchObject({
      kind: 'error',
      error: { message: expect.stringContaining('In a session, the shell runs only') as string },
    });
    expect(sent.some(({ name }) => name === 'createIndexes')).toBe(false);
    expect((await run('s.startTransaction({ autocommit: true })')).outcome).toMatchObject({
      kind: 'error',
      error: { message: expect.stringContaining('does not take the option') as string },
    });
  });
});
