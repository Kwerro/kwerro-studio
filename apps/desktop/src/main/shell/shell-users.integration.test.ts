// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { MongoClient, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShellConfirmRequest, ShellEvaluateResponse } from '@burrowly/shared';
import { AggregateService } from '../aggregate/aggregate-service';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { WriteService, type WriteServiceOptions } from '../edit/write-service';
import { ScriptRunner } from '../script/script-runner';
import { startMongod } from '../test-mongod';
import { ShellService } from './shell-service';
import { startEngineHost } from './test-engine-child';

/*
 * User and role commands end to end: user code in the real engine, through
 * the real ShellService and WriteService, on a real server, with every
 * command the client sends recorded. Commands are checked by what the server
 * then holds, since the driver blanks some of them in its monitoring.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000043';
const USER_COMMANDS = new Set([
  'createUser',
  'updateUser',
  'dropUser',
  'grantRolesToUser',
  'revokeRolesFromUser',
  'createRole',
  'updateRole',
  'dropRole',
  'grantPrivilegesToRole',
  'revokePrivilegesFromRole',
  'grantRolesToRole',
  'revokeRolesFromRole',
  'dropAllUsersFromDatabase',
  'dropAllRolesFromDatabase',
]);

let server: MongoMemoryServer;
let setup: MongoClient;
let client: MongoClient;
const sent: string[] = [];
const db = () => setup.db('su');

beforeAll(async () => {
  // Test commands, for a failpoint that holds a command while the server shows it.
  server = await startMongod({ instance: { args: ['--setParameter', 'enableTestCommands=1'] } });
  setup = new MongoClient(server.getUri());
  await setup.connect();
  client = new MongoClient(server.getUri(), { monitorCommands: true });
  client.on('commandStarted', ({ commandName }) => {
    if (USER_COMMANDS.has(commandName)) sent.push(commandName);
  });
  await client.connect();
}, 120_000);

afterAll(async () => {
  await client?.close();
  await setup?.close();
  await server?.stop();
});

beforeEach(async () => {
  await db().command({ dropAllUsersFromDatabase: 1 });
  await db().command({ dropAllRolesFromDatabase: 1 });
  await setup.db('$external').command({ dropAllUsersFromDatabase: 1 });
  await db().command({ createUser: 'ann', pwd: 'not-a-real-secret', roles: ['read'] });
  await db().command({ createRole: 'clerk', privileges: [], roles: [] });
  sent.length = 0;
});

type Answer = (request: ShellConfirmRequest) => { confirmed: boolean; confirmation?: string };

const typeTheName: Answer = ({ write }) =>
  write.kind === 'user' ? { confirmed: true, confirmation: write.name } : { confirmed: true };

async function openShell(
  options: {
    readOnly?: boolean;
    answer?: Answer;
    /** Holds every confirmation's answer until it resolves. */
    pause?: Promise<void>;
    ask?: () => Promise<string | undefined>;
  } = {},
) {
  const logger = makeLogger();
  const profiles = {
    profile: vi.fn(() => Promise.resolve({ readOnly: options.readOnly ?? false })),
  } as unknown as WriteServiceOptions['profiles'];
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  const writes = new WriteService({ profiles, operations, logger });
  const asked: ShellConfirmRequest['write'][] = [];
  const forget = vi.fn(() => Promise.resolve());
  const printed: string[] = [];
  const answer = options.answer ?? typeTheName;
  const service: ShellService = new ShellService({
    passwordGate: operations.passwordGate,
    client: () => client,
    readOnly: () => Promise.resolve(options.readOnly ?? false),
    startProcess: ({ onEnded }) => startEngineHost(logger, onEnded),
    history: { record: () => Promise.resolve(), forget },
    writes,
    watches: {} as never,
    sendOutput: ({ lines }) => printed.push(...lines),
    sendStatus: () => undefined,
    askPassword: options.ask ?? (() => Promise.resolve(undefined)),
    sendConfirm: (request) => {
      asked.push(request.write);
      void (options.pause ?? Promise.resolve()).then(() =>
        setTimeout(
          () =>
            service.answerConfirm({
              shellId: request.shellId,
              confirmId: request.confirmId,
              ...answer(request),
            }),
          0,
        ),
      );
    },
    logger,
  });
  let last = '';
  const open = async () => {
    const { shellId } = await service.open({ connectionId: CONNECTION_ID, database: 'su' });
    last = shellId;
    return async (code: string): Promise<ShellEvaluateResponse> =>
      service.evaluate({ shellId, evaluationId: randomUUID(), code });
  };
  const run = await open();
  return {
    run,
    open,
    stop: () => service.stop(last),
    asked,
    printed,
    logger,
    forget,
    writes,
    scripts: new ScriptRunner({ operations, logger }),
    pipelines: new AggregateService({ operations, logger }),
  };
}

const json = (outcome: ShellEvaluateResponse['outcome']): unknown => {
  if (outcome.kind !== 'value') throw new Error(`Expected a value, got ${JSON.stringify(outcome)}`);
  return outcome.display.type === 'text' ? outcome.display.text : JSON.parse(outcome.display.ejson);
};

const failed = (outcome: ShellEvaluateResponse['outcome']): string => {
  if (outcome.kind !== 'error') throw new Error(`Expected an error, got ${outcome.kind}`);
  return outcome.error.message;
};

const OK = { ok: { $numberInt: '1' } };

async function userInfo(name: string): Promise<Document | undefined> {
  const { users } = await db().command({ usersInfo: name });
  return (users as Document[])[0];
}

async function roleInfo(name: string): Promise<Document | undefined> {
  const { roles } = await db().command({ rolesInfo: name, showPrivileges: true });
  return (roles as Document[])[0];
}

const roleNames = (entry: Document | undefined): string[] =>
  (entry?.['roles'] as { role: string }[]).map(({ role }) => role).sort();

describe('user commands', () => {
  it('grants roles at once, and revokes them after a yes', async () => {
    const { run, asked } = await openShell();
    expect(json((await run('db.grantRolesToUser("ann", ["readWrite"])')).outcome)).toEqual(OK);
    expect(asked).toEqual([]);
    expect(roleNames(await userInfo('ann'))).toEqual(['read', 'readWrite']);

    expect(json((await run('db.revokeRolesFromUser("ann", ["read"])')).outcome)).toEqual(OK);
    expect(asked).toEqual([
      { kind: 'user', operation: 'revokeRolesFromUser', name: 'ann', database: 'su', by: 'yes' },
    ]);
    expect(roleNames(await userInfo('ann'))).toEqual(['readWrite']);
  });

  it('updates a user, asking only when its roles are replaced', async () => {
    const { run, asked } = await openShell();
    await run('db.updateUser("ann", { customData: { team: "ops" } })');
    expect(asked).toEqual([]);
    expect((await userInfo('ann'))?.['customData']).toEqual({ team: 'ops' });
    await run('db.updateUser("ann", { roles: [] })');
    expect(asked).toHaveLength(1);
    expect(roleNames(await userInfo('ann'))).toEqual([]);
  });

  it('drops a user once its name is typed', async () => {
    const { run, asked } = await openShell();
    expect(json((await run('db.dropUser("ann")')).outcome)).toEqual(OK);
    expect(asked).toEqual([
      { kind: 'user', operation: 'dropUser', name: 'ann', database: 'su', by: 'name' },
    ]);
    expect(await userInfo('ann')).toBeUndefined();
  });

  it('sends nothing for a wrong name or Cancel, and Cancel stops the input', async () => {
    const wrong = await openShell({
      answer: () => ({ confirmed: true, confirmation: 'bob' }),
    });
    expect(failed((await wrong.run('db.dropUser("ann")')).outcome)).toContain('Type the name');

    const cancels = await openShell({ answer: () => ({ confirmed: false }) });
    const { outcome } = await cancels.run('db.dropUser("ann"); db.grantRolesToUser("ann", [])');
    expect(outcome).toMatchObject({ kind: 'stopped', reason: 'stop' });
    expect(sent).toEqual([]);
    expect(await userInfo('ann')).toBeDefined();
  });

  it('creates a user with no password on $external', async () => {
    const { run } = await openShell();
    const created = await run(
      'db.getSiblingDB("$external").createUser({ user: "CN=ann", roles: [{ role: "read", db: "su" }] })',
    );
    expect(json(created.outcome)).toEqual(OK);
    const { users } = await setup.db('$external').command({ usersInfo: 'CN=ann' });
    expect(users).toHaveLength(1);
  });

  it('shows the server’s refusal, without logging it or the name', async () => {
    const { run, logger } = await openShell();
    const message = failed((await run('db.grantRolesToUser("nobody-here", ["read"])')).outcome);
    expect(message).toContain('nobody-here');
    const logged = JSON.stringify([
      vi.mocked(logger.info).mock.calls,
      vi.mocked(logger.warn).mock.calls,
    ]);
    expect(logged).not.toContain('nobody-here');
  });

  it('shows users without credentials once they change', async () => {
    const { run } = await openShell();
    await run('db.grantRolesToUser("ann", ["readWrite"])');
    const shown = JSON.stringify(json((await run('show users')).outcome));
    expect(shown).toContain('readWrite');
    expect(shown).not.toContain('credentials');
    expect(JSON.stringify(json((await run('db.getUser("ann")')).outcome))).not.toContain(
      'credentials',
    );
  });
});

describe('role commands', () => {
  const privileges = '[{ resource: { db: "su", collection: "t" }, actions: ["find"] }]';

  it('creates, changes and drops a role', async () => {
    const { run, asked } = await openShell();
    await run(`db.createRole({ role: "auditor", privileges: ${privileges}, roles: [] })`);
    expect((await roleInfo('auditor'))?.['privileges']).toHaveLength(1);

    await run('db.grantRolesToRole("auditor", ["clerk"])');
    expect(roleNames(await roleInfo('auditor'))).toEqual(['clerk']);
    await run('db.revokeRolesFromRole("auditor", ["clerk"])');
    expect(roleNames(await roleInfo('auditor'))).toEqual([]);

    await run(
      'db.grantPrivilegesToRole("auditor", [{ resource: { db: "su", collection: "u" }, actions: ["find"] }])',
    );
    expect((await roleInfo('auditor'))?.['privileges']).toHaveLength(2);
    await run(`db.revokePrivilegesFromRole("auditor", ${privileges})`);
    expect((await roleInfo('auditor'))?.['privileges']).toHaveLength(1);

    await run('db.updateRole("auditor", { privileges: [] })');
    expect((await roleInfo('auditor'))?.['privileges']).toHaveLength(0);

    await run('db.dropRole("auditor")');
    expect(await roleInfo('auditor')).toBeUndefined();
    expect(asked.map((write) => write.kind === 'user' && [write.operation, write.by])).toEqual([
      ['revokeRolesFromRole', 'yes'],
      ['revokePrivilegesFromRole', 'yes'],
      ['updateRole', 'yes'],
      ['dropRole', 'name'],
    ]);
  });
});

describe('passwordPrompt()', () => {
  const SECRET = 'hunter2-marker';
  const ask = () => Promise.resolve(SECRET);

  it('returns a stand-in that shows no password however it is read', async () => {
    const { run, printed } = await openShell({ ask });
    const { outcome } = await run(`
      const p = passwordPrompt();
      print(p);
      print(String(p), "" + p, JSON.stringify(p), JSON.stringify({ a: p }));
      printjson({ a: p, b: [p] });
      print(Object.keys(p).length, Object.getOwnPropertyNames(p).length, Object.isFrozen(p));
      p
    `);
    expect(outcome).toEqual({ kind: 'value', display: { type: 'text', text: '[password]' } });
    expect(printed.join('\n')).not.toContain(SECRET);
    expect(printed[0]).toBe('[password]');
    expect(printed[3]).toBe('0 0 true');
  });

  it('works after an await, and answers the same way', async () => {
    const { run, printed } = await openShell({ ask });
    await run('await null; const p = await passwordPrompt(); print(p)');
    expect(printed).toEqual(['[password]']);
  });

  it('cannot be stored or sent as data', async () => {
    const { run } = await openShell({ ask });
    expect(failed((await run('db.t.insertOne({ x: passwordPrompt() })')).outcome)).toContain(
      'cannot be sent',
    );
    expect(await db().collection('t').countDocuments()).toBe(0);
  });

  it('is refused on a read-only connection, before asking', async () => {
    const asking = vi.fn(ask);
    const { run } = await openShell({ readOnly: true, ask: asking });
    expect(failed((await run('passwordPrompt()')).outcome)).toContain('read-only');
    expect(asking).not.toHaveBeenCalled();
  });

  it('stops the input on Cancel, so a loop that catches cannot ask again', async () => {
    const asking = vi.fn(() => Promise.resolve(undefined));
    const { run } = await openShell({ ask: asking });
    const { outcome } = await run('while (true) { try { passwordPrompt() } catch {} }');
    expect(outcome).toMatchObject({ kind: 'stopped', reason: 'stop' });
    expect(asking).toHaveBeenCalledOnce();
  });
});

async function signIn(user: string, password: string): Promise<void> {
  const uri = new URL(server.getUri());
  uri.username = encodeURIComponent(user);
  uri.password = encodeURIComponent(password);
  uri.searchParams.set('authSource', 'su');
  const signedIn = new MongoClient(uri.href, { serverSelectionTimeoutMS: 2_000 });
  try {
    await signedIn.connect();
    await signedIn.db('su').command({ ping: 1 });
  } finally {
    await signedIn.close();
  }
}

describe('commands with a password', () => {
  const SECRET = 'hunter2 "marker\\ é';

  it('creates a user who can sign in with the password', async () => {
    const { run } = await openShell({ ask: () => Promise.resolve(SECRET) });
    const created = await run(
      'db.createUser({ user: "bob", pwd: passwordPrompt(), roles: ["read"] })',
    );
    expect(json(created.outcome)).toEqual(OK);
    await expect(signIn('bob', SECRET)).resolves.toBeUndefined();
    await expect(signIn('bob', 'the wrong one')).rejects.toThrow();
    await expect(signIn('bob', '[password]')).rejects.toThrow();
  });

  it('changes a password, by either method', async () => {
    const answers = ['first new one', 'second new one'];
    const { run } = await openShell({ ask: () => Promise.resolve(answers.shift()) });
    await run('db.changeUserPassword("ann", passwordPrompt())');
    await expect(signIn('ann', 'first new one')).resolves.toBeUndefined();
    await expect(signIn('ann', 'not-a-real-secret')).rejects.toThrow();
    await run('db.updateUser("ann", { pwd: passwordPrompt() })');
    await expect(signIn('ann', 'second new one')).resolves.toBeUndefined();
    await expect(signIn('ann', 'first new one')).rejects.toThrow();
  });

  it('works through runCommand, and after an await', async () => {
    const { run } = await openShell({ ask: () => Promise.resolve(SECRET) });
    await run('db.runCommand({ createUser: "bob", pwd: passwordPrompt(), roles: [] })');
    await expect(signIn('bob', SECRET)).resolves.toBeUndefined();
    await run(
      'await null; await db.createUser({ user: "cid", pwd: await passwordPrompt(), roles: [] })',
    );
    await expect(signIn('cid', SECRET)).resolves.toBeUndefined();
  });

  it('takes a password once, and only in the input that asked', async () => {
    const { run } = await openShell({ ask: () => Promise.resolve(SECRET) });
    const twice = await run(`
      const p = passwordPrompt();
      db.createUser({ user: "bob", pwd: p, roles: [] });
      db.createUser({ user: "cid", pwd: p, roles: [] });
    `);
    expect(failed(twice.outcome)).toContain('works once');
    await expect(signIn('bob', SECRET)).resolves.toBeUndefined();
    expect(await userInfo('cid')).toBeUndefined();

    await run('const later = passwordPrompt()');
    expect(
      failed((await run('db.createUser({ user: "dan", pwd: later, roles: [] })')).outcome),
    ).toContain('works once');
    expect(await userInfo('dan')).toBeUndefined();
  });

  it('refuses an id it never gave', async () => {
    const { run } = await openShell({ ask: () => Promise.resolve(SECRET) });
    const made = await run(
      'db.runCommand({ createUser: "bob", pwd: { $burrowlyPassword: "00000000-0000-4000-8000-000000000000" }, roles: [] })',
    );
    expect(failed(made.outcome)).toContain('works once');
    expect(await userInfo('bob')).toBeUndefined();
  });

  it('shows a refusal for a user that exists, with no password in it', async () => {
    const { run, logger } = await openShell({ ask: () => Promise.resolve(SECRET) });
    const { outcome } = await run(
      'db.createUser({ user: "ann", pwd: passwordPrompt(), roles: [] })',
    );
    expect(failed(outcome)).toContain('already exists');
    expect(JSON.stringify(outcome)).not.toContain('hunter2');
    expect(
      JSON.stringify([vi.mocked(logger.info).mock.calls, vi.mocked(logger.warn).mock.calls]),
    ).not.toContain('hunter2');
  });

  it('refuses in a session', async () => {
    const { run } = await openShell({ ask: () => Promise.resolve(SECRET) });
    const inSession = await run(
      'db.getMongo().startSession().getDatabase("su").createUser({ user: "bob", pwd: passwordPrompt(), roles: [] })',
    );
    expect(failed(inSession.outcome)).toContain('cannot run in a session');
    expect(await userInfo('bob')).toBeUndefined();
  });

  it('takes an input back out of history when a typed password shows only at run time', async () => {
    const { run, forget } = await openShell();
    const code = 'db.runCommand({ createUser: "bob", ["p" + "wd"]: "x" + "y", roles: [] })';
    await run(code);
    expect(forget).toHaveBeenCalledExactlyOnceWith(
      { connectionId: CONNECTION_ID, database: 'su' },
      code,
    );
  });
});

describe('reading current operations while a password is sent', () => {
  const MARKER = 'hunter2-marker';
  const holdCreateUser = (blockTimeMS = 800) =>
    setup.db('admin').command({
      configureFailPoint: 'failCommand',
      mode: { times: 1 },
      data: { failCommands: ['createUser'], blockConnection: true, blockTimeMS },
    });
  const held = () =>
    setup
      .db('admin')
      .aggregate([{ $currentOp: { allUsers: true } }, { $match: { 'command.createUser': 'bob' } }])
      .toArray();

  it.each([
    ['db.currentOp()', 'db.currentOp({ $all: true })'],
    ['a $currentOp pipeline', 'db.getSiblingDB("admin").aggregate([{ $currentOp: {} }]).toArray()'],
    [
      'a command that aggregates',
      'db.adminCommand({ aggregate: 1, pipeline: [{ $currentOp: {} }], cursor: {} })',
    ],
  ])('never shows the password to %s, from another shell', async (_name, read) => {
    const { run, open } = await openShell({ ask: () => Promise.resolve(MARKER) });
    const other = await open();
    await holdCreateUser();
    const creating = run('db.createUser({ user: "bob", pwd: passwordPrompt(), roles: [] })');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const started = Date.now();
    const { outcome } = await other(read);
    expect(Date.now() - started).toBeGreaterThan(200);
    expect(outcome.kind).toBe('value');
    expect(JSON.stringify(outcome)).not.toContain(MARKER);
    expect(json((await creating).outcome)).toEqual(OK);
  });

  it('never copies the password into a collection, through a pipeline that writes', async () => {
    const { run, open } = await openShell({ ask: () => Promise.resolve(MARKER) });
    const other = await open();
    await holdCreateUser(1_500);
    const creating = run('db.createUser({ user: "bob", pwd: passwordPrompt(), roles: [] })');
    await vi.waitFor(async () => expect(await held()).toHaveLength(1), { timeout: 1_000 });
    const { outcome } = await other(
      'db.getSiblingDB("admin").aggregate([{ $currentOp: {} }, { $merge: { into: { db: "su", coll: "copied" } } }])',
    );
    expect(outcome.kind).not.toBe('error');
    await creating;
    const copied = await db().collection('copied').find().toArray();
    await db().collection('copied').drop();
    expect(copied.length).toBeGreaterThan(0);
    expect(JSON.stringify(copied)).not.toContain(MARKER);
  });

  it('holds back a read in the same input, however it is started', async () => {
    const { run, printed } = await openShell({ ask: () => Promise.resolve(MARKER) });
    await holdCreateUser();
    const { outcome } = await run(`
      await null;
      const password = await passwordPrompt();
      const creating = db.createUser({ user: "bob", pwd: password, roles: [] });
      const seen = [];
      for (let i = 0; i < 5; i++) {
        seen.push(await db.getSiblingDB("admin").aggregate([{ $currentOp: {} }]).toArray());
      }
      await creating;
      print(seen.length, JSON.stringify(seen));
    `);
    expect(outcome.kind).toBe('none');
    expect(printed.join('\n')).toMatch(/^5 /);
    expect(printed.join('\n')).not.toContain(MARKER);
    await expect(signIn('bob', MARKER)).resolves.toBeUndefined();
  });

  it('kills a held command on Stop, leaving no user, and opens the gate after', async () => {
    const { run, open, stop } = await openShell({ ask: () => Promise.resolve(MARKER) });
    await setup.db('admin').command({
      configureFailPoint: 'failCommand',
      mode: { times: 1 },
      data: { failCommands: ['createUser'], blockConnection: true, blockTimeMS: 20_000 },
    });
    const creating = run('db.createUser({ user: "bob", pwd: passwordPrompt(), roles: [] })');
    await vi.waitFor(async () => expect(await held()).toHaveLength(1), { timeout: 3_000 });
    stop();
    expect((await creating).outcome).toMatchObject({ kind: 'stopped', reason: 'stop' });
    // Stop's kill is sent without waiting: wait for the operation to leave the server.
    await vi.waitFor(async () => expect(await held()).toEqual([]), { timeout: 3_000 });
    expect(await userInfo('bob')).toBeUndefined();
    const other = await open();
    expect((await other('db.currentOp()')).outcome.kind).toBe('value');
  });
});

describe('reading current operations from the rest of the app', () => {
  const MARKER = 'hunter2-marker';
  // What a read could see of a password: its command, or that one is there at all.
  const HOLDS_PASSWORD = '{ $currentOp: {} }, { $match: { "command.pwd": { $exists: true } } }';
  const place = { connectionId: CONNECTION_ID, database: 'su', collection: 't' };
  type Shell = Awaited<ReturnType<typeof openShell>>;

  /** Runs `read` while the server shows a password, and gives what it returned. */
  async function whileShown<T>(read: (shell: Shell) => Promise<T>, shell?: Shell): Promise<T> {
    const opened = shell ?? (await openShell({ ask: () => Promise.resolve(MARKER) }));
    await db()
      .command({ dropUser: 'bob' })
      .catch(() => undefined);
    await setup.db('admin').command({
      configureFailPoint: 'failCommand',
      mode: { times: 1 },
      data: { failCommands: ['createUser'], blockConnection: true, blockTimeMS: 1_000 },
    });
    const creating = opened.run('db.createUser({ user: "bob", pwd: passwordPrompt(), roles: [] })');
    await vi.waitFor(
      async () =>
        expect(
          await setup
            .db('admin')
            .aggregate([
              { $currentOp: { allUsers: true } },
              { $match: { 'command.createUser': 'bob' } },
            ])
            .toArray(),
        ).toHaveLength(1),
      { timeout: 900 },
    );
    const result = await read(opened);
    // It waited: by the time it ends, the server has finished with the password.
    expect(await userInfo('bob')).toBeDefined();
    expect(json((await creating).outcome)).toEqual(OK);
    return result;
  }

  it.each([
    ['db.currentOp()', 'db.currentOp()'],
    [
      'explain of them',
      'db.adminCommand({ explain: { aggregate: 1, pipeline: [{ $currentOp: {} }], cursor: {} } })',
    ],
  ])('holds back Script mode’s %s', async (_name, statement) => {
    const reply = await whileShown(({ scripts }) =>
      scripts.run({ ...place, requestId: randomUUID(), statement }),
    );
    expect(JSON.stringify(reply)).not.toContain(MARKER);
    expect(JSON.stringify(reply)).not.toContain('createUser');
  });

  it('holds back a count of them', async () => {
    const statement = `db.aggregate([${HOLDS_PASSWORD}]).itcount()`;
    const reply = await whileShown(({ scripts }) =>
      scripts.run({ ...place, requestId: randomUUID(), statement }),
    );
    expect(reply).toMatchObject({ kind: 'value', value: '{"$numberInt":"0"}' });
  });

  it('holds back Script mode’s db.aggregate, a page or a count', async () => {
    const request = { ...place, pipeline: '[]', script: `db.aggregate([${HOLDS_PASSWORD}])` };
    const page = await whileShown(({ pipelines }) =>
      pipelines.run({ ...request, requestId: randomUUID(), skip: 0, limit: 20 }),
    );
    expect(page.documents).toEqual([]);
    const count = await whileShown(({ pipelines }) =>
      pipelines.count({ ...request, requestId: randomUUID() }),
    );
    expect(count).toEqual({ count: 0 });
  });

  it('holds back a Script mode pipeline that copies them', async () => {
    const script = `db.aggregate([${HOLDS_PASSWORD}, { $merge: { into: { db: "su", coll: "copied" } } }])`;
    const preview = await whileShown(({ writes }) =>
      writes.pipelinePreview({ ...place, pipeline: '[]', script }),
    );
    expect(preview.output).toBe(0);
    // Previewed first, so that the run itself meets the password.
    const shell = await openShell({ ask: () => Promise.resolve(MARKER) });
    const { previewId } = await shell.writes.pipelinePreview({ ...place, pipeline: '[]', script });
    await whileShown(
      ({ writes }) => writes.pipelineRun({ previewId, requestId: randomUUID() }),
      shell,
    );
    expect(await db().collection('copied').countDocuments()).toBe(0);
  });

  it('lets a password through while a pipeline waits for its confirmation', async () => {
    await db().collection('copied').insertOne({ old: true });
    let release = () => {};
    const { run, open, asked } = await openShell({
      ask: () => Promise.resolve(MARKER),
      answer: () => ({ confirmed: true, confirmation: 'copied' }),
      pause: new Promise<void>((resolve) => (release = resolve)),
    });
    const other = await open();
    const copying = other(
      'db.getSiblingDB("admin").aggregate([{ $currentOp: {} }, { $out: { db: "su", coll: "copied" } }])',
    );
    await vi.waitFor(() => expect(asked).toHaveLength(1), { timeout: 2_000 });
    const creating = run('db.createUser({ user: "bob", pwd: passwordPrompt(), roles: [] })');
    await vi.waitFor(async () => expect(await userInfo('bob')).toBeDefined(), { timeout: 2_000 });
    release();
    expect((await copying).outcome.kind).not.toBe('error');
    expect(json((await creating).outcome)).toEqual(OK);
    const copied = await db().collection('copied').find().toArray();
    await db().collection('copied').drop();
    expect(JSON.stringify(copied)).not.toContain(MARKER);
  });
});

describe('refusals, with nothing sent', () => {
  it('runs none on a read-only connection', async () => {
    const { run, asked } = await openShell({ readOnly: true });
    for (const code of [
      'db.createUser({ user: "bob", roles: [] })',
      'db.updateUser("ann", { roles: [] })',
      'db.dropUser("ann")',
      'db.grantRolesToUser("ann", ["read"])',
      'db.revokeRolesFromUser("ann", ["read"])',
      'db.createRole({ role: "r", privileges: [], roles: [] })',
      'db.updateRole("clerk", { roles: [] })',
      'db.dropRole("clerk")',
      'db.grantPrivilegesToRole("clerk", [])',
      'db.revokePrivilegesFromRole("clerk", [])',
      'db.grantRolesToRole("clerk", ["read"])',
      'db.revokeRolesFromRole("clerk", ["read"])',
    ]) {
      expect(failed((await run(code)).outcome)).toContain('read-only');
    }
    expect(sent).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('refuses a typed password, however it was built', async () => {
    const { run } = await openShell();
    for (const code of [
      'db.createUser({ user: "bob", pwd: "hunter2", roles: [] })',
      'const made = "hun" + "ter2"; db.runCommand({ createUser: "bob", ["p" + "wd"]: made, roles: [] })',
      'db.updateUser("ann", { pwd: "hunter2" })',
    ]) {
      const message = failed((await run(code)).outcome);
      expect(message).toContain('passwordPrompt()');
      expect(message).not.toContain('hunter2');
    }
    expect(sent).toEqual([]);
  });

  it('refuses dropping everything, and running in a session', async () => {
    const { run } = await openShell();
    expect(failed((await run('db.runCommand({ dropAllUsersFromDatabase: 1 })')).outcome)).toContain(
      'one at a time',
    );
    const inSession = await run(
      'db.getMongo().startSession().getDatabase("su").grantRolesToUser("ann", ["read"])',
    );
    expect(failed(inSession.outcome)).toContain('cannot run in a session');
    expect(sent).toEqual([]);
  });
});
