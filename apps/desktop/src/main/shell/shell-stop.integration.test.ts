// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { MongoClient, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  vi,
} from 'vitest';
import type { ShellEvaluateResponse, ShellHostRequest, ShellStatusEvent } from '@burrowly/shared';
import { runShellHost } from '../../shell-host/host';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { WriteService, type WriteServiceOptions } from '../edit/write-service';
import { startMongod } from '../test-mongod';
import { ShellProcess, type ShellChild } from './shell-process';
import { PasswordGate } from './password-gate';
import { ShellService } from './shell-service';

/*
 * Stop and the limits end to end: the real host relay and bundled worker in a
 * worker thread (so Stop crosses threads as in the app), the real ShellService
 * and WriteService, and a real server. Checks that busy code stops, that the
 * input's operations on the server are killed and its cursors closed, that an
 * index build is aborted, and the time limit, the memory cap and a crash.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000043';
/** A filter the server takes a second per document to run. */
const SLOW = '{ $where: "sleep(1000) || true" }';

/** A shell host in this process: the app's relay, with its worker in a thread. */
class WorkerChild implements ShellChild {
  private toHost: (message: unknown) => void = () => undefined;
  private fromHost: (message: unknown) => void = () => undefined;
  private exitListener: (code: number) => void = () => undefined;
  private worker: Worker | undefined;
  private exited = false;

  constructor() {
    runShellHost({
      port: {
        postMessage: (message) => this.fromHost(message),
        onMessage: (listener) => (this.toHost = listener),
      },
      workerPath: inject('shellWorkerPath'),
      wasmPath: inject('quickjsWasmPath'),
      // The utility process exits when its worker fails.
      onFatal: () => {
        if (this.exited) return;
        this.exited = true;
        this.exitListener(1);
      },
      createWorker: (path, options) => (this.worker = new Worker(path, options)),
    });
    children.push(this);
  }

  postMessage(message: ShellHostRequest): void {
    this.toHost(message);
  }
  onMessage(listener: (message: unknown) => void): void {
    this.fromHost = listener;
  }
  onExit(listener: (code: number) => void): void {
    this.exitListener = listener;
  }
  kill(): void {
    this.exited = true;
    void this.worker?.terminate();
  }
  /** The worker dies as if it crashed. */
  crash(): void {
    void this.worker?.terminate();
  }
}

const children: WorkerChild[] = [];
let server: MongoMemoryServer;
let setup: MongoClient;
let client: MongoClient;
const sent: { name: string; command: Document }[] = [];
const db = () => setup.db('stop');

beforeAll(async () => {
  // Test commands, for the fail point that holds an index build.
  server = await startMongod({ instance: { args: ['--setParameter', 'enableTestCommands=1'] } });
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
  await db()
    .collection<Document & { _id: number }>('slow')
    .insertMany(Array.from({ length: 20 }, (_, n) => ({ _id: n })));
  sent.length = 0;
});

afterEach(() => {
  for (const child of children.splice(0)) child.kill();
});

function openShell(options: { timeLimitMs?: number } = {}) {
  const logger = makeLogger();
  const profiles = {
    profile: vi.fn(() => Promise.resolve({ readOnly: false })),
  } as unknown as WriteServiceOptions['profiles'];
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  const writes = new WriteService({ profiles, operations, logger });
  const statuses: ShellStatusEvent[] = [];
  const service = new ShellService({
    passwordGate: new PasswordGate(),
    client: () => client,
    readOnly: () => Promise.resolve(false),
    startProcess: ({ onEnded }) =>
      ShellProcess.start({ fork: () => new WorkerChild(), logger, ...(onEnded && { onEnded }) }),
    history: { record: () => Promise.resolve(), forget: () => Promise.resolve() },
    writes,
    // No change streams here: shell-watch.integration.test.ts has them.
    watches: {} as never,
    sendOutput: () => undefined,
    sendStatus: (status) => statuses.push(status),
    askPassword: () => Promise.resolve(undefined),
    sendConfirm: () => undefined,
    logger,
    ...(options.timeLimitMs !== undefined && { timeLimitMs: options.timeLimitMs }),
  });
  return { service, statuses, logger };
}

async function open(options?: { timeLimitMs?: number }) {
  const shell = openShell(options);
  const { shellId } = await shell.service.open({ connectionId: CONNECTION_ID, database: 'stop' });
  const start = (code: string) => {
    const evaluationId = randomUUID();
    const result = shell.service.evaluate({ shellId, evaluationId, code });
    return { evaluationId, result };
  };
  const run = (code: string): Promise<ShellEvaluateResponse> => start(code).result;
  const stop = () => shell.service.stop(shellId);
  return { ...shell, shellId, start, run, stop };
}

/** The input's operations the server is running now. */
async function serverOperations(evaluationId: string): Promise<Document[]> {
  const comment = `burrowly-shell:${evaluationId}`;
  return setup
    .db('admin')
    .aggregate([
      { $currentOp: { allUsers: true, idleConnections: false } },
      {
        $match: {
          $or: [{ 'command.comment': comment }, { 'cursor.originatingCommand.comment': comment }],
        },
      },
    ])
    .toArray();
}

async function openCursors(): Promise<number> {
  const status = await setup.db('admin').command({ serverStatus: 1 });
  const metrics = status['metrics'] as { cursor: { open: { total: unknown } } };
  return Number(metrics.cursor.open.total);
}

const shownText = (response: ShellEvaluateResponse): unknown => {
  const { outcome } = response;
  if (outcome.kind !== 'value') throw new Error(`Expected a value, got ${JSON.stringify(outcome)}`);
  return outcome.display.type === 'text' ? outcome.display.text : JSON.parse(outcome.display.ejson);
};

describe('Stop', () => {
  it('stops busy JavaScript at once, keeping the shell’s variables', async () => {
    const { start, run, stop } = await open();
    await run('let kept = 5');
    const { result } = start('while (true) {}');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const started = Date.now();
    expect(stop()).toEqual({ stopped: true });
    expect((await result).outcome).toEqual({ kind: 'stopped', reason: 'stop', restarted: false });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(shownText(await run('kept'))).toEqual({ $numberInt: '5' });
  });

  it('kills the input’s operation on the server, not leaving it to its time limit', async () => {
    const { start, stop } = await open();
    const { evaluationId, result } = start(`db.slow.find(${SLOW}).toArray()`);
    await vi.waitFor(async () => expect(await serverOperations(evaluationId)).toHaveLength(1), {
      timeout: 5_000,
    });
    stop();
    expect((await result).outcome).toMatchObject({ kind: 'stopped', reason: 'stop' });
    await vi.waitFor(async () => expect(await serverOperations(evaluationId)).toEqual([]), {
      timeout: 3_000,
    });
    expect(sent.some(({ name }) => name === 'killOp')).toBe(true);
  });

  it('kills a getMore, and closes the cursors the input opened', async () => {
    const { start, stop } = await open();
    const before = await openCursors();
    const { evaluationId, result } = start(
      `const c = db.slow.find(${SLOW}).batchSize(1); c.next(); c.next(); c.next()`,
    );
    await vi.waitFor(
      async () =>
        expect(
          (await serverOperations(evaluationId)).map(
            (operation) => (operation['command'] as Document)['getMore'] as unknown,
          ),
        ).toEqual([expect.anything()]),
      { timeout: 10_000 },
    );
    stop();
    expect((await result).outcome).toMatchObject({ kind: 'stopped', reason: 'stop' });
    await vi.waitFor(async () => expect(await serverOperations(evaluationId)).toEqual([]), {
      timeout: 3_000,
    });
    await vi.waitFor(async () => expect(await openCursors()).toBe(before), { timeout: 3_000 });
  }, 20_000);

  it('aborts an index build, leaving no index', async () => {
    const admin = setup.db('admin');
    const { start, stop } = await open();
    const building = () =>
      admin
        .aggregate([
          { $currentOp: { allUsers: true, idleConnections: false } },
          { $match: { 'command.createIndexes': 'slow' } },
        ])
        .toArray();
    await admin.command({ configureFailPoint: 'hangAfterStartingIndexBuild', mode: 'alwaysOn' });
    try {
      const { result } = start('db.slow.createIndex({ held: 1 })');
      await vi.waitFor(async () => expect((await building()).length).toBeGreaterThan(0), {
        timeout: 5_000,
      });
      stop();
      expect((await result).outcome).toMatchObject({ kind: 'stopped', reason: 'stop' });
      // The kill is sent without waiting; the build must be gone while the failpoint still holds it.
      await vi.waitFor(async () => expect(await building()).toEqual([]), { timeout: 5_000 });
    } finally {
      await admin.command({ configureFailPoint: 'hangAfterStartingIndexBuild', mode: 'off' });
    }
    await vi.waitFor(
      async () => {
        const names = (await db().collection('slow').indexes()).map((index) => index.name);
        expect(names).toEqual(['_id_']);
      },
      { timeout: 3_000 },
    );
  });
});

describe('limits', () => {
  it('stops busy JavaScript at the time limit', async () => {
    const { run } = await open({ timeLimitMs: 500 });
    expect((await run('while (true) {}')).outcome).toEqual({
      kind: 'stopped',
      reason: 'timeLimit',
      restarted: false,
    });
  });

  it('ends a slow server operation at the time limit, killing it', async () => {
    const { start } = await open({ timeLimitMs: 1_500 });
    const { evaluationId, result } = start(`db.slow.find(${SLOW}).toArray()`);
    const started = Date.now();
    expect((await result).outcome).toEqual({
      kind: 'stopped',
      reason: 'timeLimit',
      restarted: false,
    });
    // Long before the operation's own 30 s, and before the host's watchdog.
    expect(Date.now() - started).toBeLessThan(4_000);
    await vi.waitFor(async () => expect(await serverOperations(evaluationId)).toEqual([]), {
      timeout: 3_000,
    });
  });

  it('starts the shell again when an input runs out of memory', async () => {
    const { run } = await open();
    await run('let before = 1');
    expect(
      (await run('const big = []; while (true) big.push("x".repeat(1000000))')).outcome,
    ).toEqual({ kind: 'stopped', reason: 'memory', restarted: true });
    expect(shownText(await run('typeof before'))).toBe('undefined');
    expect(shownText(await run('db.slow.countDocuments()'))).toEqual({ $numberInt: '20' });
  }, 30_000);

  it('marks a crashed shell, kills what it ran on the server, and restarts', async () => {
    const { service, shellId, start, run, statuses } = await open();
    const { evaluationId, result } = start(`db.slow.find(${SLOW}).toArray()`);
    await vi.waitFor(async () => expect(await serverOperations(evaluationId)).toHaveLength(1), {
      timeout: 5_000,
    });
    children.at(-1)?.crash();
    expect((await result).outcome).toEqual({ kind: 'hostEnded', reason: 'crashed' });
    expect(statuses.at(-1)).toMatchObject({ status: 'crashed' });
    await vi.waitFor(async () => expect(await serverOperations(evaluationId)).toEqual([]), {
      timeout: 3_000,
    });
    await service.restart(shellId);
    expect(shownText(await run('1 + 1'))).toEqual({ $numberInt: '2' });
  });

  it('logs no input, output or values while stopping', async () => {
    const { start, stop, logger } = await open();
    const { result } = start('const secretValue = "secret"; while (true) {}');
    await new Promise((resolve) => setTimeout(resolve, 200));
    stop();
    await result;
    const logged = Object.values(logger).flatMap(
      (log: (...args: unknown[]) => void) => vi.mocked(log).mock.calls,
    );
    expect(logged.length).toBeGreaterThan(0);
    expect(JSON.stringify(logged)).not.toMatch(/secret/);
  });
});
