// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { MongoClient, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CurrentOpsFilter, CurrentOpsResponse } from '@burrowly/shared';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { WriteService, type WriteServiceOptions } from '../edit/write-service';
import { startMongod } from '../test-mongod';
import { OpsService } from './ops-service';

/*
 * Current operations and killOp against a real mongod with users: what is
 * listed and how it is filtered; a user without the right to see others'
 * operations sees their own; another client's password command never
 * reaches a response; the password gate holds reads back; killOp ends an
 * operation, which then leaves the server, and refuses one that ended,
 * changed, or a read-only connection; nothing of an operation is logged.
 * `pnpm test:integration`.
 */

const ROOT = 'root';
const ROOT_PASSWORD = 'root-password';
const READER = 'reader';
const READER_PASSWORD = 'reader-password';
const CONNECTION_ID = '00000000-0000-4000-8000-00000000000a';
const SECRET = 'ann@example.com';
const PASSWORD_MARKER = 'marker-pw-7c1f';

let server: MongoMemoryServer;
let port: number;
let root: MongoClient;
let reader: MongoClient;

const uri = (user: string, password: string) =>
  `mongodb://${user}:${encodeURIComponent(password)}@127.0.0.1:${port}/?authSource=admin`;

beforeAll(async () => {
  server = await startMongod({
    auth: { enable: true, customRootName: ROOT, customRootPwd: ROOT_PASSWORD },
  });
  port = Number(new URL(server.getUri()).port);
  root = new MongoClient(uri(ROOT, ROOT_PASSWORD));
  await root.connect();
  await root.db('admin').command({
    createUser: READER,
    pwd: READER_PASSWORD,
    roles: [{ role: 'readWrite', db: 'ops' }],
  });
  await root.db('admin').command({ createUser: 'changing', pwd: 'first', roles: [] });
  await root
    .db('ops')
    .collection<{ _id: number } & Document>('slow')
    .insertMany(Array.from({ length: 60 }, (_, i) => ({ _id: i, email: SECRET })));
  reader = new MongoClient(uri(READER, READER_PASSWORD));
  await reader.connect();
}, 180_000);

afterAll(async () => {
  await reader?.close();
  await root?.close();
  await server?.stop();
});

function services(client: MongoClient, options: { readOnly?: boolean } = {}) {
  const logger = makeLogger();
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  const profiles = {
    profile: vi.fn(() => Promise.resolve({ readOnly: options.readOnly ?? false })),
  } as unknown as WriteServiceOptions['profiles'];
  return {
    ops: new OpsService({ operations, logger }),
    writes: new WriteService({ profiles, operations, logger }),
    operations,
    logger,
  };
}

const list = (ops: OpsService, filter: CurrentOpsFilter = {}): Promise<CurrentOpsResponse> =>
  ops.current({ requestId: randomUUID(), connectionId: CONNECTION_ID, filter });

/** A slow query from its own client on ops.slow; resolves to how it ended. */
function slowQuery(client: MongoClient): Promise<unknown> {
  return client
    .db('ops')
    .collection('slow')
    .find({ $where: 'sleep(100) || true' }, { comment: `slow-${SECRET}` })
    .toArray()
    .then(
      () => 'finished',
      (error: unknown) => error,
    );
}

async function waitFor(ops: OpsService, filter: CurrentOpsFilter) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const found = (await list(ops, filter)).operations;
    if (found.length > 0) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The operation never showed.');
}

describe('current operations', () => {
  it('lists another client’s query with its command, and filters on the server', async () => {
    const other = new MongoClient(uri(ROOT, ROOT_PASSWORD));
    await other.connect();
    const ended = slowQuery(other);
    try {
      const { ops } = services(root);
      const [operation] = await waitFor(ops, { namespace: 'ops.slow' });
      expect(operation).toMatchObject({
        kind: 'query',
        namespace: 'ops.slow',
        active: true,
        users: ['root@admin'],
        mine: true,
        internal: false,
        commandName: 'find',
      });
      expect(operation?.command).toContain(SECRET);
      expect(operation?.command).not.toContain('lsid');
      // By database, kind and time running; its own read is never listed.
      expect((await list(ops, { namespace: 'ops' })).operations).toHaveLength(1);
      expect((await list(ops, { namespace: 'op' })).operations).toHaveLength(0);
      expect((await list(ops, { namespace: 'ops.slow', kinds: ['insert'] })).operations).toEqual(
        [],
      );
      expect((await list(ops, { namespace: 'ops.slow', minSeconds: 3600 })).operations).toEqual([]);
      const all = await list(ops);
      expect(all.scope).toBe('all');
      expect(all.operations.some(({ command }) => command?.includes('burrowly-ops:'))).toBe(false);
    } finally {
      await other.close(true);
      await ended;
    }
  });

  it('lists only the user’s own operations when they may not see others', async () => {
    const other = new MongoClient(uri(ROOT, ROOT_PASSWORD));
    await other.connect();
    const ended = slowQuery(other);
    try {
      await waitFor(services(root).ops, { namespace: 'ops.slow' });
      const result = await list(services(reader).ops, { namespace: 'ops.slow' });
      expect(result).toMatchObject({ scope: 'own', operations: [] });
    } finally {
      await other.close(true);
      await ended;
    }
  });

  it('never sends another client’s password, while it is being hashed', async () => {
    const { ops } = services(root);
    const other = new MongoClient(uri(ROOT, ROOT_PASSWORD));
    await other.connect();
    let running = true;
    const changing = (async () => {
      for (let n = 0; running; n += 1) {
        await other.db('admin').command({ updateUser: 'changing', pwd: `${PASSWORD_MARKER}-${n}` });
      }
    })();
    const seen: string[] = [];
    let hidden = 0;
    try {
      const until = Date.now() + 10_000;
      while (Date.now() < until && hidden < 3) {
        const result = await list(ops, { namespace: 'admin' });
        seen.push(JSON.stringify(result));
        hidden += result.operations.filter(
          (operation) => operation.commandName === 'updateUser',
        ).length;
      }
    } finally {
      running = false;
      await changing;
      await other.close();
    }
    // The command was caught running, and none of it was sent.
    expect(hidden).toBeGreaterThan(0);
    for (const text of seen) expect(text).not.toContain(PASSWORD_MARKER);
    const caught = seen
      .flatMap((text) => (JSON.parse(text) as CurrentOpsResponse).operations)
      .filter((operation) => operation.commandName === 'updateUser');
    for (const operation of caught) {
      expect(operation.commandHidden).toBe('password');
      expect(operation.command).toBeUndefined();
    }
  });

  it('waits for a password command of its own to end before reading', async () => {
    const { ops, operations } = services(root);
    let release!: () => void;
    const holding = operations.passwordGate.sendingPassword(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    let read = false;
    const reading = list(ops).then(() => (read = true));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(read).toBe(false);
    release();
    await holding;
    await reading;
    expect(read).toBe(true);
  });

  it('logs how many, never what', async () => {
    const other = new MongoClient(uri(ROOT, ROOT_PASSWORD));
    await other.connect();
    const ended = slowQuery(other);
    try {
      const { ops, logger } = services(root);
      await waitFor(ops, { namespace: 'ops.slow' });
      const logged = JSON.stringify(
        [logger.debug, logger.info, logger.warn, logger.error].flatMap(
          (method) => vi.mocked(method).mock.calls,
        ),
      );
      expect(logged).toContain('ops.current');
      for (const hidden of [SECRET, 'ops.slow', 'find', 'COLLSCAN']) {
        expect(logged).not.toContain(hidden);
      }
    } finally {
      await other.close(true);
      await ended;
    }
  });
});

describe('server status', () => {
  it('returns serverStatus without the cluster time, readable as one document', async () => {
    const { ops, logger } = services(root);
    const { status, at } = await ops.serverStatus({
      requestId: randomUUID(),
      connectionId: CONNECTION_ID,
    });
    const parsed = JSON.parse(status) as Document;
    expect(parsed).toMatchObject({
      process: expect.stringMatching(/^mongod/) as unknown,
      ok: { $numberDouble: '1.0' },
    });
    expect(parsed['$clusterTime']).toBeUndefined();
    expect(parsed['operationTime']).toBeUndefined();
    expect(new Date(at).getTime()).not.toBeNaN();
    const logged = JSON.stringify(vi.mocked(logger.debug).mock.calls);
    expect(logged).not.toContain(String(parsed['host']));
  });
});

describe('killOp', () => {
  it('ends an operation, which then leaves the server', async () => {
    const other = new MongoClient(uri(ROOT, ROOT_PASSWORD));
    await other.connect();
    const ended = slowQuery(other);
    try {
      const { ops, writes } = services(root);
      const [operation] = await waitFor(ops, { namespace: 'ops.slow' });
      if (!operation) throw new Error('No operation.');
      expect(
        await writes.killOp({
          connectionId: CONNECTION_ID,
          opid: operation.opid,
          expected: { kind: 'query', namespace: 'ops.slow' },
        }),
      ).toEqual({ killed: true });
      expect(await ended).toMatchObject({ code: 11601 });
      await expect
        .poll(async () => (await list(ops, { namespace: 'ops.slow' })).operations.length)
        .toBe(0);
    } finally {
      await other.close(true);
    }
  });

  it('refuses one that ended, one that changed, and read-only connections, killing nothing', async () => {
    const other = new MongoClient(uri(ROOT, ROOT_PASSWORD));
    await other.connect();
    const ended = slowQuery(other);
    try {
      const { ops, writes } = services(root);
      const [operation] = await waitFor(ops, { namespace: 'ops.slow' });
      if (!operation) throw new Error('No operation.');
      await expect(
        writes.killOp({
          connectionId: CONNECTION_ID,
          opid: operation.opid,
          expected: { kind: 'query', namespace: 'ops.other' },
        }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      await expect(
        services(root, { readOnly: true }).writes.killOp({
          connectionId: CONNECTION_ID,
          opid: operation.opid,
          expected: { kind: 'query', namespace: 'ops.slow' },
        }),
      ).rejects.toMatchObject({ code: 'READ_ONLY' });
      // Still running: nothing was killed.
      expect((await list(ops, { namespace: 'ops.slow' })).operations).toHaveLength(1);
      await expect(
        writes.killOp({
          connectionId: CONNECTION_ID,
          opid: 2_000_000_000,
          expected: { kind: 'query', namespace: 'ops.slow' },
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    } finally {
      await other.close(true);
      await ended;
    }
  });

  it('lets a user without the right to see others end their own operation', async () => {
    const ended = slowQuery(reader);
    const { ops, writes } = services(reader);
    const [operation] = await waitFor(ops, { namespace: 'ops.slow' });
    if (!operation) throw new Error('No operation.');
    expect(
      await writes.killOp({
        connectionId: CONNECTION_ID,
        opid: operation.opid,
        expected: { kind: 'query', namespace: 'ops.slow' },
      }),
    ).toEqual({ killed: true });
    expect(await ended).toMatchObject({ code: 11601 });
  });
});
