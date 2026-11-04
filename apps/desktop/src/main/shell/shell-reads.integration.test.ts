// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Decimal128, Double, Int32, Long, MongoClient, type Document } from 'mongodb';
import type { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ShellOperationSchema,
  type ShellCallReply,
  type ShellDisplay,
  type ShellOutcome,
} from '@burrowly/shared';
import { quickjsWasmPath } from '../../../../../packages/shell/tooling/vite-plugin';
import { ShellEngine } from '../../shell-host/engine';
import { startMongod, startReplSet } from '../test-mongod';
import {
  SHELL_MAX_CURSORS,
  SHELL_MAX_TIME_MS,
  ShellCursors,
  runShellRead,
  shellCallError,
} from './shell-reads';

/*
 * The shell's reads end to end, in one process: user code in the real
 * engine and prelude, calls answered by `runShellRead` on a real server,
 * every command the client sends recorded. Proves the values and their
 * types, cursors and `it`, the limits, Stop, and that only reads (and only
 * listed commands) reach the server.
 */

/** Every command a shell read may send; anything else reaching the server fails the test. */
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
  'listDatabases',
  'collStats',
  'dbStats',
  'buildInfo',
  'serverStatus',
  'hostInfo',
  'getCmdLineOpts',
  'currentOp',
  'listCommands',
  'usersInfo',
  'rolesInfo',
  // Only ever { profile: -1 }, which reads the level; checked below.
  'profile',
]);
/** A filter that takes about 1 ms per document, to make a read slow on purpose. */
/** About 5 s over the 250 people, so it is still running when the test stops it. */
const SLOW =
  '{ $expr: { $function: { body: "function () { sleep(20); return true; }", args: [], lang: "js" } } }';

const wasm = readFileSync(quickjsWasmPath());

interface Run {
  outcome: ShellOutcome;
  printed: string[];
}

/** A shell on `client`: inputs run in a real engine, calls answered as ShellService does. */
async function openShell(client: MongoClient, { database = 'shell', readOnly = false } = {}) {
  const stopFlag = new Int32Array(new SharedArrayBuffer(4));
  const engine = await ShellEngine.create({ wasm, stopFlag });
  const cursors = new ShellCursors();
  let calls = new AbortController();
  const run = async (code: string, timeLimitMs = 60_000): Promise<Run> => {
    const evaluationId = randomUUID();
    const printed: string[] = [];
    calls = new AbortController();
    const signal = calls.signal;
    const { outcome } = await engine.evaluate(code, {
      timeLimitMs,
      database,
      onPrint: (text) => printed.push(text),
      onCall: async (raw): Promise<ShellCallReply> => {
        const operation = ShellOperationSchema.parse(raw);
        if (operation.op === 'use' || operation.op === 'passwordPrompt') {
          return { ok: true, ejson: 'null' };
        }
        try {
          return await runShellRead(operation, { client, readOnly, evaluationId, signal, cursors });
        } catch (error: unknown) {
          return { ok: false, error: shellCallError(error, signal) };
        }
      },
    });
    calls.abort();
    cursors.endEvaluation(evaluationId);
    return { outcome, printed };
  };
  const stop = () => {
    Atomics.store(stopFlag, 0, 1);
    calls.abort();
  };
  return { run, stop, cursors };
}

function displayOf(outcome: ShellOutcome): ShellDisplay {
  if (outcome.kind !== 'value') throw new Error(`Expected a value, got ${JSON.stringify(outcome)}`);
  return outcome.display;
}

/** The shown value as plain JSON (canonical Extended JSON, parsed). */
const json = (outcome: ShellOutcome): unknown => {
  const display = displayOf(outcome);
  if (display.type === 'text') return display.text;
  return JSON.parse(display.ejson);
};

let server: MongoMemoryServer;
let setup: MongoClient;
let client: MongoClient;
const sent: { name: string; command: Document }[] = [];

beforeAll(async () => {
  server = await startMongod();
  setup = new MongoClient(server.getUri());
  await setup.connect();
  const people = setup.db('shell').collection<Document & { _id: number }>('people');
  await people.insertMany(
    Array.from({ length: 250 }, (_, n) => ({
      _id: n,
      name: `person ${n}`,
      group: n % 3,
      big: Long.fromString('9007199254740993'),
      price: Decimal128.fromString('1.10'),
      whole: new Double(2),
      small: new Int32(n),
    })),
  );
  await people.createIndex({ group: 1 });
  await setup.db('shell').createCollection('capped', { capped: true, size: 4096 });
  await setup.db('shell').command({ createUser: 'ann', pwd: 'not-a-real-secret', roles: [] });
  client = new MongoClient(server.getUri(), { monitorCommands: true });
  client.on('commandStarted', (event) =>
    sent.push({ name: event.commandName, command: event.command }),
  );
  await client.connect();
}, 120_000);

afterAll(async () => {
  // Nothing but reads, and only listed commands, ever reached the server.
  expect(sent.length).toBeGreaterThan(0);
  expect(sent.filter(({ name }) => !READ_COMMANDS.has(name)).map(({ name }) => name)).toEqual([]);
  for (const { command } of sent.filter(({ name }) => name === 'profile')) {
    expect(Number(command['profile'])).toBe(-1);
  }
  await client?.close();
  await setup?.close();
  await server?.stop();
});

describe('shell reads', () => {
  it('reads documents with every type kept, without await', async () => {
    const { run } = await openShell(client);
    expect(json((await run('db.people.findOne({ _id: 1 })')).outcome)).toEqual({
      _id: { $numberInt: '1' },
      name: 'person 1',
      group: { $numberInt: '1' },
      big: { $numberLong: '9007199254740993' },
      price: { $numberDecimal: '1.10' },
      whole: { $numberDouble: '2.0' },
      small: { $numberInt: '1' },
    });
    expect(
      json(
        (
          await run(
            'db.people.find({ group: 2 }, { name: 1 }).sort({ _id: -1 }).limit(2).toArray()',
          )
        ).outcome,
      ),
    ).toEqual([
      { _id: { $numberInt: '248' }, name: 'person 248' },
      { _id: { $numberInt: '245' }, name: 'person 245' },
    ]);
    // A value read back is written back unchanged: a Long stays a Long, a whole double a Double.
    expect(
      json((await run('const p = db.people.findOne({ _id: 3 }); [p.big, p.whole]')).outcome),
    ).toEqual([{ $numberLong: '9007199254740993' }, { $numberDouble: '2.0' }]);
  });

  it('shows 20 documents of a cursor; `it` goes on, and other cursors close as inputs end', async () => {
    const { run, cursors } = await openShell(client);
    const first = displayOf((await run('db.people.find().sort({ _id: 1 })')).outcome);
    expect(first).toMatchObject({ type: 'data', shape: 'documents', more: true });
    expect((JSON.parse((first as { ejson: string }).ejson) as unknown[]).length).toBe(20);
    expect(cursors.size).toBe(1);
    const next = displayOf((await run('it')).outcome) as { ejson: string };
    expect((JSON.parse(next.ejson) as Array<{ _id: unknown }>)[0]?._id).toEqual({
      $numberInt: '20',
    });
    // A cursor read in part inside an input closes when it ends; the `it` cursor stays.
    await run('const c = db.people.find(); c.next()');
    expect(cursors.size).toBe(1);
    // What it read stays readable; reading on past that needs the closed server cursor.
    expect(json((await run('c.next()._id')).outcome)).toEqual({ $numberInt: '1' });
    expect((await run('c.itcount()')).outcome).toMatchObject({
      kind: 'error',
      error: {
        message: 'This cursor is closed: cursors close when the input that opened them ends.',
      },
    });
    // A cursor read to the end closes at once.
    await run('db.people.find({ _id: { $lt: 3 } }).toArray()');
    expect(cursors.size).toBe(1);
  });

  it('runs loops with print, over many batches', async () => {
    const { run } = await openShell(client);
    const { printed } = await run('db.people.find({ group: 0 }).forEach((p) => print(p.name))');
    expect(printed).toHaveLength(84);
    expect(printed[83]).toBe('person 249');
    expect(json((await run('db.people.find().itcount()')).outcome)).toEqual({ $numberInt: '250' });
    expect(
      json((await run('let n = 0; for (const p of db.people.find()) n += 1; n')).outcome),
    ).toEqual({
      $numberInt: '250',
    });
  });

  it('counts, finds distinct values and aggregates', async () => {
    const { run } = await openShell(client);
    expect(json((await run('db.people.countDocuments({ group: 1 })')).outcome)).toEqual({
      $numberInt: '83',
    });
    expect(json((await run('db.people.estimatedDocumentCount()')).outcome)).toEqual({
      $numberInt: '250',
    });
    expect(json((await run('db.people.count()')).outcome)).toEqual({ $numberInt: '250' });
    expect(json((await run('db.people.find({ group: 1 }).count()')).outcome)).toEqual({
      $numberInt: '83',
    });
    expect(json((await run('db.people.distinct("group")')).outcome)).toEqual([
      { $numberInt: '0' },
      { $numberInt: '1' },
      { $numberInt: '2' },
    ]);
    expect(
      json(
        (
          await run(
            'db.people.aggregate([{ $group: { _id: "$group", n: { $sum: 1 } } }, { $sort: { _id: 1 } }]).toArray()',
          )
        ).outcome,
      ),
    ).toEqual([
      { _id: { $numberInt: '0' }, n: { $numberInt: '84' } },
      { _id: { $numberInt: '1' }, n: { $numberInt: '83' } },
      { _id: { $numberInt: '2' }, n: { $numberInt: '83' } },
    ]);
  });

  it('describes collections and databases', async () => {
    const { run } = await openShell(client);
    expect(json((await run('db.getCollectionNames()')).outcome)).toEqual(['capped', 'people']);
    expect(json((await run('db.people.getIndexes().map((i) => i.name)')).outcome)).toEqual([
      '_id_',
      'group_1',
    ]);
    expect(
      json(
        (await run('[db.capped.isCapped(), db.people.isCapped(), db.nothing.exists()]')).outcome,
      ),
    ).toEqual([true, false, null]);
    expect(json((await run('db.people.stats().count')).outcome)).toEqual({ $numberInt: '250' });
    expect(json((await run('typeof db.version()')).outcome)).toBe('string');
    expect((await run('show collections')).printed).toEqual(['capped', 'people']);
    expect((await run('show dbs')).printed.map((line) => line.split(' ')[0])).toContain('shell');
  });

  it('works after an await, with promises', async () => {
    const { run } = await openShell(client);
    expect(
      json(
        (await run('await Promise.resolve().then(() => db.people.countDocuments({ group: 2 }))'))
          .outcome,
      ),
    ).toEqual({ $numberInt: '83' });
  });

  it('caps the time limit, marks each operation with its input, and refuses unknown options', async () => {
    const { run } = await openShell(client);
    sent.length = 0;
    await run('db.people.find().maxTimeMS(999999).limit(1).toArray()');
    await run('db.people.find().maxTimeMS(5).limit(1).toArray()');
    const finds = sent.filter(({ name }) => name === 'find').map(({ command }) => command);
    expect(finds.map((command) => Number(command['maxTimeMS']))).toEqual([SHELL_MAX_TIME_MS, 5]);
    expect(String(finds[0]?.['comment'])).toMatch(/^burrowly-shell:[0-9a-f-]{36}$/);
    expect(
      (await run('db.people.find({}, {}, { tailable: true }).toArray()')).outcome,
    ).toMatchObject({
      kind: 'error',
      error: { name: 'BurrowlyError', message: 'find() does not take the option "tailable".' },
    });
  });

  it('refuses pipelines that write and commands not listed, sending nothing', async () => {
    const { run } = await openShell(client);
    sent.length = 0;
    expect((await run('db.people.aggregate([{ $out: "copy" }]).toArray()')).outcome).toMatchObject({
      kind: 'error',
      error: {
        name: 'BurrowlyError',
        message: expect.stringContaining(
          'writes ($out or $merge), which this shell cannot do',
        ) as string,
      },
    });
    expect((await run('db.runCommand({ drop: "people" })')).outcome).toMatchObject({
      kind: 'error',
      error: {
        message: expect.stringContaining(
          'This command writes, which this shell cannot do',
        ) as string,
      },
    });
    expect(sent).toEqual([]);
    expect(json((await run('db.runCommand({ ping: 1 }).ok')).outcome)).toEqual({
      $numberDouble: '1.0',
    });
  });

  it('shows the server’s refusal of a query', async () => {
    const { run } = await openShell(client);
    expect((await run('db.people.find({ a: { $gtt: 1 } }).toArray()')).outcome).toMatchObject({
      kind: 'error',
      error: {
        name: 'MongoServerError',
        message: expect.stringContaining('unknown operator: $gtt') as string,
      },
    });
  });

  it(`keeps at most ${SHELL_MAX_CURSORS} cursors open`, async () => {
    const { run, cursors } = await openShell(client);
    const { outcome } = await run(
      `const open = []; for (let i = 0; i <= ${SHELL_MAX_CURSORS}; i++) { const c = db.people.find(); c.hasNext(); open.push(c) }`,
    );
    expect(outcome).toMatchObject({
      kind: 'error',
      error: { message: expect.stringContaining('at most 32 cursors') as string },
    });
    expect(cursors.size).toBe(0);
  });

  it('stops a slow read at once, keeping the shell’s variables', async () => {
    const { run, stop } = await openShell(client);
    await run('let kept = 1');
    const started = Date.now();
    setTimeout(stop, 300);
    expect((await run(`db.people.find(${SLOW}).toArray()`)).outcome).toEqual({
      kind: 'stopped',
      reason: 'stop',
      restarted: false,
    });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(json((await run('kept')).outcome)).toEqual({ $numberInt: '1' });
  });
});

describe('shell commands', () => {
  it('runs read commands from the table, and the helpers built on them', async () => {
    const { run } = await openShell(client);
    expect(
      json((await run('db.adminCommand({ listDatabases: 1 }).databases.length > 0')).outcome),
    ).toBe(true);
    expect(json((await run('db.serverCmdLineOpts().ok')).outcome)).toEqual({
      $numberDouble: '1.0',
    });
    expect(json((await run('Array.isArray(db.currentOp().inprog)')).outcome)).toBe(true);
    expect(json((await run('db.getProfilingLevel()')).outcome)).toEqual({ $numberInt: '0' });
    expect(json((await run('db.people.latencyStats().toArray().length')).outcome)).toEqual({
      $numberInt: '1',
    });
    expect((await run('db.people.getShardDistribution()')).outcome).toMatchObject({
      kind: 'error',
      error: { message: 'This collection is not sharded.' },
    });
  });

  it('lists users and roles without credentials, and never asks for them', async () => {
    const { run } = await openShell(client);
    sent.length = 0;
    expect(json((await run('db.getUsers().users.map((u) => u.user)')).outcome)).toEqual(['ann']);
    expect(json((await run('"credentials" in db.getUser("ann")')).outcome)).toBe(false);
    expect(JSON.stringify(json((await run('show users')).outcome))).not.toContain('credentials');
    expect(json((await run('Array.isArray(db.getRoles())')).outcome)).toBe(true);
    expect(sent.some(({ command }) => 'showCredentials' in command)).toBe(false);
    sent.length = 0;
    expect((await run('db.getUsers({ showCredentials: true })')).outcome).toMatchObject({
      kind: 'error',
      error: { message: expect.stringContaining('a field is not one') as string },
    });
    expect(sent).toEqual([]);
  });

  it('refuses writes on read-only connections, and commands not in the table, sending nothing', async () => {
    const readOnly = await openShell(client, { readOnly: true });
    sent.length = 0;
    for (const command of [
      '{ drop: "people" }',
      '{ profile: 1 }',
      '{ insert: "people", documents: [{}] }',
    ]) {
      expect((await readOnly.run(`db.runCommand(${command})`)).outcome, command).toMatchObject({
        kind: 'error',
        error: { message: expect.stringContaining('This connection is read-only') as string },
      });
    }
    expect((await readOnly.run('db.adminCommand({ fsync: 1 })')).outcome).toMatchObject({
      kind: 'error',
      error: { message: expect.stringContaining('does not run this command') as string },
    });
    expect(
      (await readOnly.run('db.runCommand({ createUser: "bob", pwd: "x", roles: [] })')).outcome,
    ).toMatchObject({
      kind: 'error',
      error: { message: expect.stringContaining('This connection is read-only') as string },
    });
    expect(sent).toEqual([]);
    // Reads still run, the profiler's level included.
    expect(json((await readOnly.run('db.getProfilingStatus().was')).outcome)).toEqual({
      $numberInt: '0',
    });
    // On a writable connection a write is not refused as read-only, but not run yet either.
    const writable = await openShell(client);
    expect((await writable.run('db.runCommand({ drop: "people" })')).outcome).toMatchObject({
      kind: 'error',
      error: { message: 'This command writes, which this shell cannot do.' },
    });
    expect(await setup.db('shell').collection('people').countDocuments()).toBe(250);
  });
});

describe('shell reads on a replica set', () => {
  let replSet: MongoMemoryReplSet;
  let replClient: MongoClient;

  beforeAll(async () => {
    replSet = await startReplSet({ replSet: { count: 1 } });
    replClient = new MongoClient(replSet.getUri());
    await replClient.connect();
    await replClient
      .db('shell')
      .collection<Document & { _id: number }>('items')
      .insertMany(Array.from({ length: 30 }, (_, n) => ({ _id: n })));
  }, 120_000);

  afterAll(async () => {
    await replClient?.close();
    await replSet?.stop();
  });

  it('reads and goes on with `it`', async () => {
    const { run } = await openShell(replClient);
    expect(displayOf((await run('db.items.find()')).outcome)).toMatchObject({ more: true });
    const rest = displayOf((await run('it')).outcome) as { ejson: string; more?: boolean };
    expect(JSON.parse(rest.ejson)).toHaveLength(10);
    expect(rest.more).toBeUndefined();
    expect(
      json((await run('db.adminCommand({ replSetGetStatus: 1 }).members.length')).outcome),
    ).toEqual({
      $numberInt: '1',
    });
  });
});
