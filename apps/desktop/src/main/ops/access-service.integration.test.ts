// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { startMongod } from '../test-mongod';
import { AccessService, toUserEntry } from './access-service';

/*
 * The users and roles viewer against a real mongod with users: one
 * database's users, the deployment's, and database by database when that is
 * refused; one user with what it inherits; roles with their privileges and
 * built-in ones marked; never credentials or custom data; only counts logged.
 * `pnpm test:integration`.
 */

const ROOT = 'root';
const ROOT_PASSWORD = 'root-password';
const CONNECTION_ID = '00000000-0000-4000-8000-00000000000b';
const SECRET = 'custom-data-marker-91e';
/** What a stored SCRAM credential holds; none of it may reach a response. */
const CREDENTIAL_WORDS = ['credentials', 'storedKey', 'serverKey', 'salt', 'iterationCount'];

let server: MongoMemoryServer;
let port: number;
let root: MongoClient;
let clerk: MongoClient;

const uri = (user: string, password: string, source = 'admin') =>
  `mongodb://${user}:${encodeURIComponent(password)}@127.0.0.1:${port}/?authSource=${source}`;

beforeAll(async () => {
  server = await startMongod({
    auth: { enable: true, customRootName: ROOT, customRootPwd: ROOT_PASSWORD },
  });
  port = Number(new URL(server.getUri()).port);
  root = new MongoClient(uri(ROOT, ROOT_PASSWORD));
  await root.connect();
  const shop = root.db('shop');
  await shop.collection('orders').insertOne({ total: 1 });
  await shop.command({
    createRole: 'auditor',
    privileges: [{ resource: { db: 'shop', collection: 'orders' }, actions: ['find'] }],
    roles: [{ role: 'read', db: 'shop' }],
  });
  await shop.command({
    createUser: 'clerk',
    pwd: 'clerk-password',
    roles: [{ role: 'readWrite', db: 'shop' }],
    authenticationRestrictions: [{ clientSource: ['127.0.0.1'] }],
  });
  await shop.command({
    createUser: 'watcher',
    pwd: 'watcher-password',
    roles: [{ role: 'auditor', db: 'shop' }],
    customData: { note: SECRET },
  });
  clerk = new MongoClient(uri('clerk', 'clerk-password', 'shop'));
  await clerk.connect();
}, 180_000);

afterAll(async () => {
  await clerk?.close();
  await root?.close();
  await server?.stop();
});

function access(client: MongoClient) {
  const logger = makeLogger();
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  return { service: new AccessService({ operations, logger }), logger };
}

const users = (service: AccessService, database: string | null, user?: string) =>
  service.users({
    requestId: randomUUID(),
    connectionId: CONNECTION_ID,
    database,
    ...(user !== undefined && { user }),
  });

function expectNothingSecret(value: unknown) {
  const text = JSON.stringify(value);
  for (const word of [...CREDENTIAL_WORDS, SECRET, 'customData', 'SCRAM-SHA-256:']) {
    expect(text).not.toContain(word);
  }
}

describe('users', () => {
  it('lists one database’s users with their roles, without what they inherit', async () => {
    const { service } = access(root);
    const result = await users(service, 'shop');
    expect(result.unreadable).toEqual([]);
    const clerkEntry = result.users.find((entry) => entry.user === 'clerk');
    expect(clerkEntry).toEqual({
      user: 'clerk',
      db: 'shop',
      roles: [{ role: 'readWrite', db: 'shop' }],
      mechanisms: ['SCRAM-SHA-1', 'SCRAM-SHA-256'],
    });
    expect(result.users.map((entry) => entry.user).sort()).toEqual(['clerk', 'watcher']);
    expectNothingSecret(result);
  });

  it('lists the whole deployment’s users', async () => {
    const result = await users(access(root).service, null);
    expect(result.users.map(({ user, db }) => `${user}@${db}`).sort()).toEqual([
      'clerk@shop',
      'root@admin',
      'watcher@shop',
    ]);
    expectNothingSecret(result);
  });

  it('reads database by database when the deployment’s is refused, saying which could not be read', async () => {
    const result = await users(access(clerk).service, null);
    expect(result.users).toEqual([]);
    expect(result.unreadable).toContain('shop');
    expect(result.truncated).toBe(false);
  });

  it('shows one user with the roles and privileges it inherits', async () => {
    const result = await users(access(root).service, 'shop', 'watcher');
    const [watcher] = result.users;
    expect(watcher?.inheritedRoles).toEqual(
      expect.arrayContaining([
        { role: 'auditor', db: 'shop' },
        { role: 'read', db: 'shop' },
      ]),
    );
    expect(watcher?.inheritedPrivileges).toContainEqual({
      resource: { db: 'shop', collection: 'orders' },
      actions: expect.arrayContaining(['find']) as unknown,
    });
    expectNothingSecret(result);
    const [detailed] = (await users(access(root).service, 'shop', 'clerk')).users;
    expect(detailed?.authenticationRestrictions).toEqual([{ clientSource: ['127.0.0.1'] }]);
    expect(await users(access(root).service, 'shop', 'nobody')).toMatchObject({ users: [] });
    await expect(users(access(root).service, null, 'watcher')).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
  });

  it('keeps nothing of an entry but what it lists, credentials and custom data included', () => {
    const entry = toUserEntry(
      {
        user: 'x',
        db: 'y',
        roles: [],
        credentials: { 'SCRAM-SHA-256': { storedKey: 'k', serverKey: 's', salt: 'n' } },
        customData: { note: SECRET },
      },
      false,
    );
    expectNothingSecret(entry);
  });
});

describe('roles', () => {
  it('lists a database’s roles with privileges and what they inherit, built-in ones marked', async () => {
    const { service, logger } = access(root);
    const own = await service.roles({
      requestId: randomUUID(),
      connectionId: CONNECTION_ID,
      database: 'shop',
      builtin: false,
    });
    expect(own.roles).toHaveLength(1);
    expect(own.roles[0]).toMatchObject({
      role: 'auditor',
      db: 'shop',
      builtin: false,
      roles: [{ role: 'read', db: 'shop' }],
      privileges: [{ resource: { db: 'shop', collection: 'orders' }, actions: ['find'] }],
    });
    expect(own.roles[0]?.inheritedPrivileges.length).toBeGreaterThan(1);
    const all = await service.roles({
      requestId: randomUUID(),
      connectionId: CONNECTION_ID,
      database: 'shop',
      builtin: true,
    });
    expect(all.roles.find((role) => role.role === 'readWrite')).toMatchObject({ builtin: true });
    expect(all.roles.find((role) => role.role === 'auditor')).toMatchObject({ builtin: false });

    const logged = JSON.stringify(
      [logger.debug, logger.info, logger.warn, logger.error].flatMap(
        (method) => vi.mocked(method).mock.calls,
      ),
    );
    expect(logged).toContain('access.roles');
    for (const hidden of ['auditor', 'shop', 'orders']) expect(logged).not.toContain(hidden);
  });
});
