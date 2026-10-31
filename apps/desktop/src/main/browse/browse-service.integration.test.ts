// SPDX-License-Identifier: GPL-3.0-or-later

import { MongoClient } from 'mongodb';
import { type MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  defaultConnectionForm,
  type ConnectionProfile,
  type ConnectionSecrets,
} from '@burrowly/shared';
import { ConnectionService } from '../connections/connection-service';
import { makeLogger } from '../connections/test-helpers';
import { BrowseService } from './browse-service';
import { startMongod } from '../test-mongod';

/*
 * Runs against a real mongod with access control, seeded with a collection,
 * a view and a time-series collection. `pnpm test:integration`.
 */

const ROOT_USER = 'burrowly-root';
const ROOT_PASSWORD = 'correct horse';
const READER = 'shop-reader';
const READER_PASSWORD = 'reads only shop';

let server: MongoMemoryServer;
let port: number;

beforeAll(async () => {
  server = await startMongod({
    auth: { enable: true, customRootName: ROOT_USER, customRootPwd: ROOT_PASSWORD },
  });
  port = Number(new URL(server.getUri()).port);
  const root = new MongoClient(
    `mongodb://${ROOT_USER}:${encodeURIComponent(ROOT_PASSWORD)}@127.0.0.1:${port}/?authSource=admin`,
  );
  try {
    const shop = root.db('shop');
    await shop.collection('orders').insertMany([{ total: 5 }, { total: 500 }]);
    await shop.createCollection('big_orders', {
      viewOn: 'orders',
      pipeline: [{ $match: { total: { $gt: 100 } } }],
    });
    await shop.createCollection('readings', { timeseries: { timeField: 'at' } });
    await root.db('other').collection('things').insertOne({ x: 1 });
    await shop.command({
      createUser: READER,
      pwd: READER_PASSWORD,
      roles: [{ role: 'read', db: 'shop' }],
    });
  } finally {
    await root.close();
  }
}, 120_000);

afterAll(async () => {
  await server?.stop();
});

let counter = 0;
function profileFor(username: string, authSource: string): ConnectionProfile {
  counter += 1;
  return {
    id: `00000000-0000-4000-8000-${counter.toString().padStart(12, '0')}`,
    name: 'Test',
    folder: '',
    color: 'none',
    readOnly: false,
    rememberHistory: true,
    editorMode: 'form',
    connection: {
      ...defaultConnectionForm(),
      hosts: [{ host: '127.0.0.1', port }],
      auth: { mechanism: 'DEFAULT', username, authSource },
    },
    createdAt: '2026-10-30T00:00:00.000Z',
    updatedAt: '2026-10-30T00:00:00.000Z',
  };
}

const sessions: ConnectionService[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.closeAll()));
});

async function connectAs(username: string, password: string, authSource: string) {
  const profile = profileFor(username, authSource);
  const secrets: ConnectionSecrets = { password };
  const connections = new ConnectionService({
    store: {
      getWithSecrets: (id) => Promise.resolve(id === profile.id ? { profile, secrets } : undefined),
      pinHostKey: () => Promise.resolve(),
    },
    logger: makeLogger(),
    onStateChanged: () => undefined,
    timeoutMs: 3_000,
  });
  sessions.push(connections);
  expect((await connections.connect({ id: profile.id })).status).toBe('connected');
  const browse = new BrowseService({ sessions: connections, logger: makeLogger() });
  return { browse, connections, connectionId: profile.id };
}

describe('BrowseService against mongod', () => {
  it('lists every database with sizes for an administrator', async () => {
    const { browse, connectionId } = await connectAs(ROOT_USER, ROOT_PASSWORD, 'admin');
    const { databases } = await browse.listDatabases({ connectionId });
    const names = databases.map((d) => d.name);
    expect(names).toEqual(expect.arrayContaining(['admin', 'other', 'shop']));
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    expect(databases.find((d) => d.name === 'shop')?.sizeOnDisk).toBeGreaterThan(0);
  });

  it('lists collections, views and time-series collections without their buckets', async () => {
    const { browse, connectionId } = await connectAs(ROOT_USER, ROOT_PASSWORD, 'admin');
    const { collections } = await browse.listCollections({ connectionId, database: 'shop' });
    expect(collections).toEqual([
      { name: 'big_orders', type: 'view' },
      { name: 'orders', type: 'collection' },
      { name: 'readings', type: 'timeseries' },
      // The server keeps view definitions here; it is a real collection the user may inspect.
      { name: 'system.views', type: 'collection' },
    ]);
  });

  it('shows a user only the databases it may read, and explains the others', async () => {
    const { browse, connectionId } = await connectAs(READER, READER_PASSWORD, 'shop');
    const { databases } = await browse.listDatabases({ connectionId });
    expect(databases.map((d) => d.name)).toEqual(['shop']);
    const { collections } = await browse.listCollections({ connectionId, database: 'shop' });
    expect(collections.map((c) => c.name)).toContain('orders');
    // With no privilege at all on a database, authorizedCollections does not help.
    await expect(browse.listCollections({ connectionId, database: 'other' })).rejects.toMatchObject(
      { code: 'UNAUTHORIZED' },
    );
  });

  it('returns an empty list for a database that does not exist', async () => {
    const { browse, connectionId } = await connectAs(ROOT_USER, ROOT_PASSWORD, 'admin');
    await expect(browse.listCollections({ connectionId, database: 'missing' })).resolves.toEqual({
      collections: [],
    });
  });

  it('refuses once the connection is closed', async () => {
    const { browse, connections, connectionId } = await connectAs(
      ROOT_USER,
      ROOT_PASSWORD,
      'admin',
    );
    await connections.disconnect(connectionId);
    await expect(browse.listDatabases({ connectionId })).rejects.toMatchObject({
      code: 'NOT_CONNECTED',
    });
  });
});
