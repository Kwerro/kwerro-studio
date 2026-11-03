// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Double, Long, MongoClient, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ShellCallReply,
  ShellConfirmRequest,
  ShellEvaluateResponse,
  ShellHostRequest,
} from '@burrowly/shared';
import { quickjsWasmPath } from '../../../../../packages/shell/tooling/vite-plugin';
import { ShellEngine } from '../../shell-host/engine';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { WriteService, type WriteServiceOptions } from '../edit/write-service';
import { startMongod } from '../test-mongod';
import { ShellProcess, type ShellChild } from './shell-process';
import { ShellService } from './shell-service';

/*
 * The shell's writes end to end: user code in the real engine, through the
 * real ShellService and WriteService, on a real server, with every command
 * the client sends recorded. Checks results and stored types, the
 * confirmations of policy A (nothing destructive is sent without one),
 * Cancel, read-only refusal, write commands, pipelines that write, and
 * partial failures.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000042';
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
]);

const wasm = readFileSync(quickjsWasmPath());

/** A shell host in this process: the real engine behind the host protocol. */
class EngineChild implements ShellChild {
  private listener: (message: unknown) => void = () => undefined;
  private readonly waiting = new Map<number, (reply: ShellCallReply) => void>();
  private nextCall = 0;

  constructor(
    private readonly engine: ShellEngine,
    private readonly stopFlag: Int32Array,
  ) {}

  postMessage(message: ShellHostRequest): void {
    if (message.type === 'stop') {
      Atomics.store(this.stopFlag, 0, 1);
      return;
    }
    if (message.type === 'reply') {
      this.waiting.get(message.callId)?.(message.reply);
      this.waiting.delete(message.callId);
      return;
    }
    const { evaluationId, code, timeLimitMs, database } = message;
    void this.engine
      .evaluate(code, {
        timeLimitMs,
        database,
        onPrint: (text) =>
          this.listener({ type: 'print', evaluationId, lines: [text], dropped: 0 }),
        onCall: (operation) =>
          new Promise((resolve) => {
            const callId = this.nextCall++;
            this.waiting.set(callId, resolve);
            this.listener({ type: 'call', evaluationId, callId, operation });
          }),
      })
      .then(({ outcome, notice }) =>
        this.listener({ type: 'result', evaluationId, outcome, ...(notice && { notice }) }),
      );
  }
  onMessage(listener: (message: unknown) => void): void {
    this.listener = listener;
    queueMicrotask(() => listener({ type: 'ready' }));
  }
  onExit(): void {}
  kill(): void {}
}

let server: MongoMemoryServer;
let setup: MongoClient;
let client: MongoClient;
const sent: { name: string; command: Document }[] = [];
const writesSent = () =>
  sent.filter(({ name }) => WRITE_COMMANDS.has(name)).map(({ name }) => name);
const db = () => setup.db('sw');

beforeAll(async () => {
  server = await startMongod();
  setup = new MongoClient(server.getUri());
  await setup.connect();
  client = new MongoClient(server.getUri(), { monitorCommands: true });
  client.on('commandStarted', (event) =>
    sent.push({ name: event.commandName, command: event.command }),
  );
  await client.connect();
}, 120_000);

afterAll(async () => {
  await client?.close();
  await setup?.close();
  await server?.stop();
});

beforeEach(async () => {
  await db().dropDatabase();
  sent.length = 0;
});

/** How the user answers each confirmation: by default, by typing the name asked for. */
type Answer = (request: ShellConfirmRequest) => { confirmed: boolean; confirmation?: string };

const typeTheName: Answer = ({ write }) => {
  if (write.kind === 'pipeline')
    return { confirmed: true, confirmation: write.preview.target.collection };
  const { confirm } = write.preview;
  return confirm.by === 'name'
    ? { confirmed: true, confirmation: confirm.name }
    : { confirmed: true };
};

async function openShell(options: { readOnly?: boolean; answer?: Answer } = {}) {
  const logger = makeLogger();
  const profiles = {
    profile: vi.fn(() => Promise.resolve({ readOnly: options.readOnly ?? false })),
  } as unknown as WriteServiceOptions['profiles'];
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  const writes = new WriteService({ profiles, operations, logger });
  const asked: ShellConfirmRequest[] = [];
  const answer = options.answer ?? typeTheName;
  const service: ShellService = new ShellService({
    client: () => client,
    readOnly: () => Promise.resolve(options.readOnly ?? false),
    startProcess: async ({ onEnded }) => {
      const stopFlag = new Int32Array(new SharedArrayBuffer(4));
      const engine = await ShellEngine.create({ wasm, stopFlag });
      return ShellProcess.start({
        fork: () => new EngineChild(engine, stopFlag),
        logger,
        ...(onEnded && { onEnded }),
      });
    },
    history: { record: () => Promise.resolve() },
    writes,
    sendOutput: () => undefined,
    sendStatus: () => undefined,
    sendConfirm: (request) => {
      asked.push(request);
      setTimeout(
        () =>
          service.answerConfirm({
            shellId: request.shellId,
            confirmId: request.confirmId,
            ...answer(request),
          }),
        0,
      );
    },
    logger,
  });
  const { shellId } = await service.open({ connectionId: CONNECTION_ID, database: 'sw' });
  const run = async (code: string): Promise<ShellEvaluateResponse> =>
    service.evaluate({ shellId, evaluationId: randomUUID(), code });
  return { run, asked };
}

const json = (outcome: ShellEvaluateResponse['outcome']): unknown => {
  if (outcome.kind !== 'value') throw new Error(`Expected a value, got ${JSON.stringify(outcome)}`);
  return outcome.display.type === 'text' ? outcome.display.text : JSON.parse(outcome.display.ejson);
};

const int = (value: number) => ({ $numberInt: String(value) });

describe('shell writes', () => {
  it('inserts, updates, replaces and deletes without asking, returning what mongosh returns', async () => {
    const { run, asked } = await openShell();
    expect(json((await run('db.items.insertOne({ _id: 1, n: 1 })')).outcome)).toEqual({
      acknowledged: true,
      insertedId: int(1),
    });
    expect(
      json((await run('db.items.insertMany([{ _id: 2, n: 2 }, { _id: 3, n: 3 }])')).outcome),
    ).toEqual({
      acknowledged: true,
      insertedIds: { '0': int(2), '1': int(3) },
    });
    expect(
      json((await run('db.items.updateOne({ _id: 1 }, { $inc: { n: 10 } })')).outcome),
    ).toEqual({
      acknowledged: true,
      insertedId: null,
      matchedCount: int(1),
      modifiedCount: int(1),
      upsertedCount: int(0),
    });
    expect(
      json(
        (await run('db.items.updateMany({ n: { $lt: 5 } }, { $set: { small: true } })')).outcome,
      ),
    ).toMatchObject({
      matchedCount: int(2),
    });
    await run('db.items.replaceOne({ _id: 3 }, { n: 30 })');
    expect(
      json(
        (
          await run(
            'db.items.findOneAndUpdate({ _id: 2 }, { $set: { n: 20 } }, { returnDocument: "after" }).n',
          )
        ).outcome,
      ),
    ).toEqual(int(20));
    expect(json((await run('db.items.deleteOne({ _id: 1 })')).outcome)).toEqual({
      acknowledged: true,
      deletedCount: int(1),
    });
    expect(
      json(
        (
          await run(
            'db.items.bulkWrite([{ insertOne: { document: { _id: 4 } } }, { deleteOne: { filter: { _id: 2 } } }])',
          )
        ).outcome,
      ),
    ).toMatchObject({ insertedCount: int(1), deletedCount: int(1) });
    expect(asked).toEqual([]);
    expect(await db().collection('items').find().sort({ _id: 1 }).toArray()).toEqual([
      { _id: 3, n: 30 },
      { _id: 4 },
    ]);
  });

  it('runs the deprecated forms as the writes they stand for', async () => {
    const { run } = await openShell();
    await run('db.old.insert([{ _id: 1, n: 1 }, { _id: 2, n: 2 }])');
    await run('db.old.update({ _id: 1 }, { $set: { n: 5 } })');
    await run('db.old.save({ _id: 3, n: 3 })');
    await run('db.old.remove({ _id: 2 }, true)');
    await run('db.old.findAndModify({ query: { _id: 3 }, update: { $set: { n: 33 } } })');
    expect(await db().collection('old').find().sort({ _id: 1 }).toArray()).toEqual([
      { _id: 1, n: 5 },
      { _id: 3, n: 33 },
    ]);
  });

  it('stores every value with its type', async () => {
    const { run } = await openShell();
    await run(
      'db.types.insertOne({ _id: 1, big: NumberLong("9007199254740993"), whole: Double(2), when: ISODate("2026-11-03T00:00:00Z"), id: ObjectId("64b7f0f0f0f0f0f0f0f0f0f0") })',
    );
    const [stored] = await db()
      .collection('types')
      .find({}, { promoteValues: false, promoteLongs: false })
      .toArray();
    expect(stored?.['big']).toEqual(Long.fromString('9007199254740993'));
    expect(stored?.['whole']).toBeInstanceOf(Double);
    expect(stored?.['when']).toEqual(new Date('2026-11-03T00:00:00Z'));
  });

  it('asks before a destructive write, with the name to type, and sends nothing before the answer', async () => {
    const { run, asked } = await openShell();
    await run('db.items.insertMany([{ _id: 1 }, { _id: 2 }])');
    sent.length = 0;
    expect(json((await run('db.items.deleteMany({})')).outcome)).toEqual({
      acknowledged: true,
      deletedCount: int(2),
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.write).toMatchObject({
      kind: 'script',
      preview: {
        operation: 'deleteMany',
        confirm: { by: 'name', name: 'items', of: 'collection' },
      },
    });
    await run('db.items.insertOne({ _id: 1 })');
    expect(json((await run('db.items.drop()')).outcome)).toBe(true);
    expect(asked).toHaveLength(2);
    await run('db.createCollection("kept")');
    expect(json((await run('db.dropDatabase()')).outcome)).toMatchObject({ dropped: 'sw' });
    expect(asked.map(({ write }) => write.kind === 'script' && write.preview.operation)).toEqual([
      'deleteMany',
      'drop',
      'db.dropDatabase',
    ]);
  });

  it('stops the input on Cancel: what ran before stays, nothing after runs', async () => {
    const { run, asked } = await openShell({ answer: () => ({ confirmed: false }) });
    const { outcome } = await run(
      'db.items.insertOne({ _id: 1 }); db.items.deleteMany({}); db.items.insertOne({ _id: 2 })',
    );
    expect(outcome).toEqual({ kind: 'stopped', reason: 'stop', restarted: false });
    expect(asked).toHaveLength(1);
    expect(await db().collection('items').find().toArray()).toEqual([{ _id: 1 }]);
    expect(writesSent()).toEqual(['insert']);
  });

  it('refuses a destructive write confirmed with the wrong name', async () => {
    const { run } = await openShell({ answer: () => ({ confirmed: true, confirmation: 'wrong' }) });
    await run('db.items.insertOne({ _id: 1 })');
    expect((await run('db.items.drop()')).outcome).toMatchObject({
      kind: 'error',
      error: { message: expect.stringContaining('Type the collection name') as string },
    });
    expect(await db().collection('items').countDocuments()).toBe(1);
  });

  it('asks before dropping every index, not before dropping one', async () => {
    const { run, asked } = await openShell();
    expect(json((await run('db.items.createIndex({ a: 1 })')).outcome)).toBe('a_1');
    expect(json((await run('db.items.createIndexes([{ b: 1 }, { c: 1 }])')).outcome)).toEqual([
      'b_1',
      'c_1',
    ]);
    await run('db.items.dropIndex("a_1")');
    expect(asked).toEqual([]);
    await run('db.items.dropIndexes()');
    expect(asked).toHaveLength(1);
    expect((await db().collection('items').indexes()).map(({ name }) => name)).toEqual(['_id_']);
  });

  it('creates, renames and validates collections and views', async () => {
    const { run, asked } = await openShell();
    await run('db.createCollection("a")');
    await run('db.a.insertOne({ _id: 1 })');
    await run('db.createView("v", "a", [{ $match: {} }])');
    await run('db.a.renameCollection("b")');
    expect(json((await run('db.b.validate().valid')).outcome)).toBe(true);
    expect(asked).toEqual([]);
    expect(
      (await db().listCollections({}, { nameOnly: true }).toArray()).map(({ name }) => name).sort(),
    ).toEqual(['b', 'system.views', 'v']);
  });

  it('refuses every write on a read-only connection, sending nothing', async () => {
    const { run, asked } = await openShell({ readOnly: true });
    for (const code of [
      'db.items.insertOne({ _id: 1 })',
      'db.items.drop()',
      'db.runCommand({ insert: "items", documents: [{}] })',
      'db.items.aggregate([{ $out: "copy" }])',
    ]) {
      expect((await run(code)).outcome, code).toMatchObject({
        kind: 'error',
        error: { message: expect.stringContaining('read-only') as string },
      });
    }
    expect(asked).toEqual([]);
    expect(writesSent()).toEqual([]);
  });

  it('runs write commands as the methods they stand for, asking for the destructive ones', async () => {
    const { run, asked } = await openShell();
    await run(
      'db.runCommand({ insert: "items", documents: [{ _id: 1 }, { _id: 2 }, { _id: 3 }] })',
    );
    await run(
      'db.runCommand({ update: "items", updates: [{ q: { _id: 1 }, u: { $set: { n: 1 } } }] })',
    );
    await run('db.runCommand({ delete: "items", deletes: [{ q: { _id: 2 }, limit: 1 }] })');
    await run(
      'db.runCommand({ createIndexes: "items", indexes: [{ key: { n: 1 }, name: "n_1" }] })',
    );
    await run('db.runCommand({ create: "other" })');
    expect(asked).toEqual([]);
    expect(await db().collection('items').find().sort({ _id: 1 }).toArray()).toEqual([
      { _id: 1, n: 1 },
      { _id: 3 },
    ]);
    await run('db.runCommand({ drop: "other" })');
    expect(asked).toHaveLength(1);
    expect(
      (await db().listCollections({}, { nameOnly: true }).toArray()).map(({ name }) => name),
    ).toEqual(['items']);
  });

  it('runs pipelines that write, asking before one replaces a collection', async () => {
    const { run, asked } = await openShell();
    await run('db.items.insertMany([{ _id: 1 }, { _id: 2 }])');
    expect(json((await run('db.items.aggregate([{ $out: "copy" }]).toArray()')).outcome)).toEqual(
      [],
    );
    expect(asked).toEqual([]);
    await run('db.items.aggregate([{ $match: { _id: 1 } }, { $out: "copy" }]).toArray()');
    expect(asked).toHaveLength(1);
    expect(asked[0]?.write).toMatchObject({ kind: 'pipeline', preview: { replaces: true } });
    expect(await db().collection('copy').countDocuments()).toBe(1);
  });

  it('says what an ordered insert did before it failed', async () => {
    const { run } = await openShell();
    const { outcome } = await run('db.items.insertMany([{ _id: 1 }, { _id: 1 }, { _id: 2 }])');
    expect(outcome).toMatchObject({ kind: 'error' });
    expect(JSON.stringify(outcome)).toMatch(/1 (document was )?inserted|inserted 1/i);
    expect(await db().collection('items').countDocuments()).toBe(1);
  });
});
