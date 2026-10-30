// SPDX-License-Identifier: GPL-3.0-or-later

import type { MongoClient } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import { makeLogger } from '../connections/test-helpers';
import { BrowseService } from './browse-service';

const CONNECTION_ID = '00000000-0000-4000-8000-000000000001';

/** A stand-in client exposing only what the list operations call. */
function fakeClient({
  databases = [],
  collections = [],
  fail,
}: {
  databases?: { name: string; sizeOnDisk?: unknown; empty?: unknown }[];
  collections?: { name: string; type?: string }[];
  fail?: Error;
}) {
  const listDatabases = vi.fn(() => (fail ? Promise.reject(fail) : Promise.resolve({ databases })));
  const listCollections = vi.fn(() => ({
    toArray: () => (fail ? Promise.reject(fail) : Promise.resolve(collections)),
  }));
  const client = {
    db: () => ({ admin: () => ({ listDatabases }), listCollections }),
  } as unknown as MongoClient;
  return { client, listDatabases, listCollections };
}

function makeService(client: MongoClient | undefined) {
  const logger = makeLogger();
  const service = new BrowseService({
    sessions: { client: () => client },
    logger,
    maxTimeMs: 1234,
  });
  return { service, logger };
}

describe('BrowseService', () => {
  it('refuses connections that are not open', async () => {
    const { service } = makeService(undefined);
    await expect(service.listDatabases({ connectionId: CONNECTION_ID })).rejects.toMatchObject({
      code: 'NOT_CONNECTED',
    });
  });

  it('lists databases sorted by name, keeping only numeric sizes', async () => {
    const { client, listDatabases } = fakeClient({
      databases: [
        { name: 'zoo', sizeOnDisk: 8192, empty: false },
        { name: 'admin', sizeOnDisk: 'n/a' },
      ],
    });
    const { service } = makeService(client);
    await expect(service.listDatabases({ connectionId: CONNECTION_ID })).resolves.toEqual({
      databases: [{ name: 'admin' }, { name: 'zoo', sizeOnDisk: 8192, empty: false }],
    });
    expect(listDatabases).toHaveBeenCalledWith({ authorizedDatabases: true, maxTimeMS: 1234 });
  });

  it('lists collections by type and hides time-series buckets', async () => {
    const { client, listCollections } = fakeClient({
      collections: [
        { name: 'weather', type: 'timeseries' },
        { name: 'system.buckets.weather', type: 'collection' },
        { name: 'active_users', type: 'view' },
        { name: 'users', type: 'collection' },
        { name: 'legacy' },
      ],
    });
    const { service } = makeService(client);
    await expect(
      service.listCollections({ connectionId: CONNECTION_ID, database: 'app' }),
    ).resolves.toEqual({
      collections: [
        { name: 'active_users', type: 'view' },
        { name: 'legacy', type: 'collection' },
        { name: 'users', type: 'collection' },
        { name: 'weather', type: 'timeseries' },
      ],
    });
    expect(listCollections).toHaveBeenCalledWith(
      {},
      { nameOnly: true, authorizedCollections: true, maxTimeMS: 1234 },
    );
  });

  it('turns driver errors into user-facing ones and logs only codes', async () => {
    const fail = Object.assign(new Error('not authorized on app: {"x": "secret"}'), {
      name: 'MongoServerError',
      code: 13,
    });
    const { client } = fakeClient({ fail });
    const { service, logger } = makeService(client);
    await expect(
      service.listCollections({ connectionId: CONNECTION_ID, database: 'app' }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(logger.warn).toHaveBeenCalledWith('browse.failed', {
      operation: 'list_collections',
      code: 'UNAUTHORIZED',
      cause: 13,
    });
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('secret');
  });
});
