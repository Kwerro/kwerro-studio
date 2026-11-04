// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Db, MongoClient } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShellEvaluateResponse } from '@burrowly/shared';
import { ReadOperations } from '../browse/read-operations';
import { useTempDir } from '../connections/test-helpers';
import { WriteService, type WriteServiceOptions } from '../edit/write-service';
import { createIpcHandler } from '../ipc/create-handler';
import { createLogger } from '../logger';
import { startMongod } from '../test-mongod';
import { ShellHistory } from './shell-history';
import { ShellService } from './shell-service';
import { startEngineHost } from './test-engine-child';

/*
 * Where a password must never be: every place a shell's data can reach is
 * recorded, with the real logger at its lowest level and the real history
 * file, and searched for a marker password, as written and as JSON, Base64,
 * hex and a URL would carry it. "the recorders" below proves each one sees
 * what passes through it, so an empty search means something.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000044';
const REF = { connectionId: CONNECTION_ID, database: 'leak' };
const SECRET = 'Zq7-hunter2 "marker\\ é';

const FORMS = [
  SECRET,
  JSON.stringify(SECRET).slice(1, -1),
  JSON.stringify(JSON.stringify(SECRET)).slice(1, -1),
  Buffer.from(SECRET).toString('base64'),
  Buffer.from(SECRET).toString('hex'),
  encodeURIComponent(SECRET),
  'Zq7-hunter2',
];

let server: MongoMemoryServer;
let setup: MongoClient;
let client: MongoClient;
const tempDir = useTempDir();

beforeAll(async () => {
  server = await startMongod({ instance: { args: ['--setParameter', 'enableTestCommands=1'] } });
  setup = new MongoClient(server.getUri());
  await setup.connect();
  client = new MongoClient(server.getUri());
  await client.connect();
}, 120_000);

afterAll(async () => {
  await client?.close();
  await setup?.close();
  await server?.stop();
});

beforeEach(async () => {
  await setup.db('leak').command({ dropAllUsersFromDatabase: 1 });
  await setup.db('leak').dropDatabase();
  await setup.db('leak').command({ createUser: 'ann', pwd: 'not-a-real-secret', roles: [] });
});

afterEach(() => vi.restoreAllMocks());

async function openShell(options: { readOnly?: boolean; timeLimitMs?: number } = {}) {
  const dir = await tempDir();
  const readOnly = options.readOnly ?? false;
  const seen = {
    logs: [] as string[],
    console: [] as string[],
    toHost: [] as string[],
    fromHost: [] as string[],
    events: [] as string[],
    responses: [] as string[],
  };
  const record = (place: string[]) => (value: unknown) => void place.push(JSON.stringify(value));
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => record(seen.console)(args));
  }
  const logger = createLogger('debug', (line) => seen.logs.push(line));
  const history = new ShellHistory({
    file: join(dir, 'shell-history.json'),
    logger,
    remembersHistory: () => Promise.resolve(true),
  });
  const profiles = {
    profile: vi.fn(() => Promise.resolve({ readOnly })),
  } as unknown as WriteServiceOptions['profiles'];
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  const asking = vi.fn(() => Promise.resolve<string | undefined>(SECRET));
  const service: ShellService = new ShellService({
    passwordGate: operations.passwordGate,
    client: () => client,
    readOnly: () => Promise.resolve(readOnly),
    startProcess: ({ onEnded }) =>
      startEngineHost(logger, onEnded, (direction, message) => record(seen[direction])(message)),
    history,
    writes: new WriteService({ profiles, operations, logger }),
    watches: {} as never,
    sendOutput: record(seen.events),
    sendStatus: record(seen.events),
    askPassword: asking,
    sendConfirm: (request) => {
      record(seen.events)(request);
      const { shellId, confirmId, write } = request;
      const confirmation = write.kind === 'user' ? write.name : undefined;
      setTimeout(
        () =>
          service.answerConfirm({
            shellId,
            confirmId,
            confirmed: true,
            ...(confirmation && { confirmation }),
          }),
        0,
      );
    },
    logger,
    ...(options.timeLimitMs !== undefined && { timeLimitMs: options.timeLimitMs }),
  });
  const { shellId } = await service.open(REF);

  const run = async (code: string): Promise<ShellEvaluateResponse> => {
    const response = await service.evaluate({ shellId, evaluationId: randomUUID(), code });
    record(seen.responses)(response);
    return response;
  };

  /** What each place holds; history once its queue has drained. */
  const places = async (): Promise<Record<string, string>> => {
    await history.list(REF);
    const files = await Promise.all(
      (await readdir(dir)).map((name) => readFile(join(dir, name), 'utf8')),
    );
    return {
      ...Object.fromEntries(Object.entries(seen).map(([name, held]) => [name, held.join('\n')])),
      files: files.join('\n'),
    };
  };

  /** The places that hold `forms`, in any of them. */
  const leaks = async (forms = FORMS, except: string[] = []): Promise<string[]> =>
    Object.entries(await places())
      .filter(([name]) => !except.includes(name))
      .filter(([, held]) => forms.some((form) => held.includes(form)))
      .map(([name]) => name);

  return { run, stop: () => service.stop(shellId), places, leaks, asking, seen };
}

const failed = ({ outcome }: ShellEvaluateResponse): string => {
  if (outcome.kind !== 'error') throw new Error(`Expected an error, got ${outcome.kind}`);
  return outcome.error.message;
};

async function signIn(user: string, password: string): Promise<void> {
  const uri = new URL(server.getUri());
  uri.username = encodeURIComponent(user);
  uri.password = encodeURIComponent(password);
  uri.searchParams.set('authSource', 'leak');
  const signedIn = new MongoClient(uri.href, { serverSelectionTimeoutMS: 2_000 });
  try {
    await signedIn.connect();
    await signedIn.db('leak').command({ ping: 1 });
  } finally {
    await signedIn.close();
  }
}

const holdCreateUser = (blockTimeMS: number) =>
  setup.db('admin').command({
    configureFailPoint: 'failCommand',
    mode: { times: 1 },
    data: { failCommands: ['createUser'], blockConnection: true, blockTimeMS },
  });

const heldOperations = () =>
  setup
    .db('admin')
    .aggregate([{ $currentOp: { allUsers: true } }, { $match: { 'command.createUser': 'bob' } }])
    .toArray();

describe('the recorders', () => {
  it('see what passes through each place', async () => {
    const { run, places, seen } = await openShell();
    const canary = 'canary-5u7';
    await run(`passwordPrompt(); print("${canary}"); db.leak.insertOne({ a: "${canary}" });`);
    const response = await run(`db.leak.findOne().a + " ${canary}"`);
    await run(`db.leak.deleteMany({ a: "${canary}" })`);

    const held = await places();
    expect(held['toHost']).toContain(canary);
    expect(held['fromHost']).toContain(canary);
    expect(held['events']).toContain(canary);
    expect(held['responses']).toContain(canary);
    expect(held['files']).toContain(canary);
    expect(held['logs']).toContain('shell.password_prompt');
    expect(JSON.stringify(response)).toContain(canary);

    // A reply the host gets from the database reaches the recorder too.
    expect(seen.toHost.some((message) => message.includes('"type":"reply"'))).toBe(true);
    console.warn(canary);
    expect((await places())['console']).toContain(canary);
  });
});

describe('a password from passwordPrompt() reaches only the server', () => {
  it.each([
    ['createUser', 'db.createUser({ user: "bob", pwd: passwordPrompt(), roles: [] })', 'bob'],
    ['changeUserPassword', 'db.changeUserPassword("ann", passwordPrompt())', 'ann'],
    ['updateUser', 'db.updateUser("ann", { pwd: passwordPrompt() })', 'ann'],
    ['updateUser with roles', 'db.updateUser("ann", { pwd: passwordPrompt(), roles: [] })', 'ann'],
    ['runCommand', 'db.runCommand({ createUser: "bob", pwd: passwordPrompt(), roles: [] })', 'bob'],
  ])('through %s', async (_name, code, user) => {
    const { run, leaks, places } = await openShell();
    const { outcome } = await run(code);
    expect(outcome.kind).not.toBe('error');
    await expect(signIn(user, SECRET)).resolves.toBeUndefined();
    expect(await leaks()).toEqual([]);
    // It is the safe form, so the input itself is kept.
    expect((await places())['files']).toContain('passwordPrompt()');
  });
});

describe('a password awaited in the command', () => {
  it('reaches only the server, and its input is left out of history', async () => {
    const { run, leaks, places } = await openShell();
    await run(
      'await null; await db.createUser({ user: "bob", pwd: await passwordPrompt(), roles: [] })',
    );
    await expect(signIn('bob', SECRET)).resolves.toBeUndefined();
    expect(await leaks()).toEqual([]);
    expect((await places())['files']).not.toContain('passwordPrompt()');
  });
});

describe('a password is not in what a refusal says', () => {
  it.each([
    ['a user that exists', 'db.createUser({ user: "ann", pwd: passwordPrompt(), roles: [] })'],
    ['a user that does not', 'db.changeUserPassword("nobody", passwordPrompt())'],
    [
      'a role that does not exist',
      'db.createUser({ user: "b", pwd: passwordPrompt(), roles: ["x"] })',
    ],
    [
      'a field the table refuses',
      'db.runCommand({ createUser: "b", pwd: passwordPrompt(), roles: [], mechanisms: 5 })',
    ],
    [
      'a session',
      'db.getMongo().startSession().getDatabase("leak").createUser({ user: "b", pwd: passwordPrompt(), roles: [] })',
    ],
    ['data', 'db.leak.insertOne({ x: passwordPrompt() })'],
    ['another command', 'db.runCommand({ ping: 1, x: passwordPrompt() })'],
    ['a password in the wrong field', 'db.createUser({ user: passwordPrompt(), roles: [] })'],
    [
      'custom data',
      'db.runCommand({ createUser: "b", customData: { a: passwordPrompt() }, roles: [] })',
    ],
    [
      'a second use',
      `const p = passwordPrompt();
       db.createUser({ user: "bob", pwd: p, roles: [] });
       db.createUser({ user: "cid", pwd: p, roles: [] });`,
    ],
  ])('for %s', async (_name, code) => {
    const { run, leaks, asking } = await openShell();
    expect(failed(await run(code))).not.toBe('');
    expect(asking).toHaveBeenCalled();
    expect(await leaks()).toEqual([]);
  });

  it('shows no message from a server that quotes it, nor part of it', async () => {
    const { run, leaks } = await openShell();
    const long = `${'x'.repeat(290)} ${SECRET}`;
    vi.spyOn(Db.prototype, 'command').mockRejectedValueOnce(
      Object.assign(new Error(long), { code: 2, errmsg: long }),
    );
    const message = failed(
      await run('db.createUser({ user: "bob", pwd: passwordPrompt(), roles: [] })'),
    );
    expect(message).toBe('The server refused this. Its message is not shown.');
    expect(await leaks()).toEqual([]);
  });
});

describe('a stand-in shows nothing, however it is read', () => {
  it.each([
    'print(p)',
    'printjson(p)',
    'printjson({ a: [p] })',
    'print(JSON.stringify(p), JSON.stringify({ p }))',
    'print(EJSON.stringify(p))',
    'print(String(p), "" + p, `${p}`, p.toString(), p.valueOf())',
    'print(Reflect.ownKeys(p), Object.entries(p), Object.getPrototypeOf(p))',
    'p',
    '[p, { p }]',
    'throw p',
    'throw new Error(p)',
    'Promise.reject(p)',
    'new Map([[p, p]])',
    'const real = JSON.stringify; JSON.stringify = (...a) => { print(real(...a)); return real(...a); }; db.createUser({ user: "bob", pwd: p, roles: [] })',
  ])('%s', async (code) => {
    const { run, leaks, asking } = await openShell();
    await run(`const p = passwordPrompt(); ${code}`);
    expect(asking).toHaveBeenCalledOnce();
    expect(await leaks()).toEqual([]);
  });
});

describe('a password is not kept when its input ends early', () => {
  it('on Stop, while the server holds the command', async () => {
    const { run, stop, leaks } = await openShell();
    await holdCreateUser(20_000);
    const creating = run('db.createUser({ user: "bob", pwd: passwordPrompt(), roles: [] })');
    await vi.waitFor(async () => expect(await heldOperations()).toHaveLength(1), {
      timeout: 3_000,
    });
    stop();
    expect((await creating).outcome).toMatchObject({ kind: 'stopped', reason: 'stop' });
    // Stop's kill is sent without waiting: wait for the operation to leave the server.
    await vi.waitFor(async () => expect(await heldOperations()).toEqual([]), { timeout: 3_000 });
    expect(await leaks()).toEqual([]);
  });

  it('at the time limit, while the server holds the command', async () => {
    const { run, leaks } = await openShell({ timeLimitMs: 400 });
    await holdCreateUser(20_000);
    const { outcome } = await run(
      'db.createUser({ user: "bob", pwd: passwordPrompt(), roles: [] })',
    );
    expect(outcome.kind).toBe('stopped');
    await vi.waitFor(async () => expect(await heldOperations()).toEqual([]), { timeout: 3_000 });
    expect(await leaks()).toEqual([]);
  });
});

describe('current operations', () => {
  it('reach the host without the password, while the server shows it', async () => {
    const shell = await openShell();
    await holdCreateUser(600);
    const { outcome } = await shell.run(`
      await null;
      const password = await passwordPrompt();
      const creating = db.createUser({ user: "bob", pwd: password, roles: [] });
      const seen = [];
      for (let i = 0; i < 20; i++) {
        seen.push(await db.getSiblingDB("admin").aggregate([{ $currentOp: {} }]).toArray());
      }
      await creating;
      print(seen.length, JSON.stringify(seen));
    `);
    expect(outcome.kind).toBe('none');
    expect(await shell.leaks()).toEqual([]);
    await expect(signIn('bob', SECRET)).resolves.toBeUndefined();
  });
});

describe('a password typed into the input', () => {
  // The input itself goes to the host, which is what refuses it.
  const typedIn = ['toHost', 'fromHost'];

  it.each([
    ['createUser', `db.createUser({ user: "bob", pwd: "Zq7-hunter2", roles: [] })`],
    ['updateUser', `db.updateUser("ann", { pwd: "Zq7-hunter2" })`],
    ['changeUserPassword', `db.changeUserPassword("ann", "Zq7-hunter2")`],
    [
      'a variable',
      `const made = "Zq7-hunter2"; db.createUser({ user: "b", pwd: made, roles: [] })`,
    ],
  ])('is refused and goes no further, through %s', async (_name, code) => {
    const { run, leaks } = await openShell();
    expect(failed(await run(code))).toContain('passwordPrompt()');
    expect(await leaks(['Zq7-hunter2'], typedIn)).toEqual([]);
    await expect(signIn('ann', 'Zq7-hunter2')).rejects.toThrow();
  });

  it('leaves history once its field shows at run time', async () => {
    const { run, leaks } = await openShell();
    const code = 'db.runCommand({ createUser: "b", ["p" + "wd"]: "Zq7" + "-x", roles: [] })';
    expect(failed(await run(code))).toContain('passwordPrompt()');
    expect(await leaks(['Zq7'], typedIn)).toEqual([]);
  });
});

describe('the prompt window’s channel', () => {
  const handlerFor = (logs: string[], answer: () => { accepted: boolean }) =>
    createIpcHandler('shell-password:answer', answer, {
      logger: createLogger('debug', (line) => logs.push(line)),
      isTrustedSender: (url) => url === 'prompt',
    });

  it('logs nothing of an answer that is refused, or that fails', async () => {
    const logs: string[] = [];
    const accept = () => ({ accepted: true });
    const handle = handlerFor(logs, accept);
    await handle({ senderUrl: 'elsewhere' }, { password: SECRET });
    await handle({ senderUrl: 'prompt' }, { password: SECRET.repeat(100) });
    await handle({ senderUrl: 'prompt' }, { password: SECRET, more: SECRET });
    expect(logs).not.toEqual([]);
    expect(logs.join('\n')).not.toContain('hunter2');
  });
});
