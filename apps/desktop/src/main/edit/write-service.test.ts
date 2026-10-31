// SPDX-License-Identifier: GPL-3.0-or-later

import type { Document, MongoClient } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import type { ConnectionProfile } from '@burrowly/shared';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { WriteService, type WriteServiceOptions } from './write-service';

const CONNECTION_ID = '00000000-0000-4000-8000-000000000001';
const TARGET = { connectionId: CONNECTION_ID, database: 'shop', collection: 'orders' };

/** Exposes the protected write path, as later write methods use it. */
class TestWrites extends WriteService {
  insert(document: Document) {
    return this.write('test_insert', CONNECTION_ID, (client) =>
      client.db('shop').collection('orders').insertOne(document),
    );
  }
}

function makeService(
  profile: Pick<ConnectionProfile, 'readOnly'> | undefined,
  client: MongoClient | undefined,
) {
  const logger = makeLogger();
  const clientFor = vi.fn(() => client);
  const profiles = {
    profile: vi.fn(() => Promise.resolve(profile)),
  } as unknown as WriteServiceOptions['profiles'];
  const operations = new ReadOperations({ sessions: { client: clientFor }, logger });
  return { service: new TestWrites({ profiles, operations, logger }), clientFor, logger };
}

function insertClient(result: Promise<unknown> = Promise.resolve({ acknowledged: true })) {
  const insertOne = vi.fn(() => result);
  const client = {
    db: () => ({ collection: () => ({ insertOne }) }),
  } as unknown as MongoClient;
  return { client, insertOne };
}

describe('WriteService.write', () => {
  it('refuses a read-only connection before touching the client', async () => {
    const { client, insertOne } = insertClient();
    const { service, clientFor, logger } = makeService({ readOnly: true }, client);
    await expect(service.insert({ a: 1 })).rejects.toMatchObject({ code: 'READ_ONLY' });
    expect(clientFor).not.toHaveBeenCalled();
    expect(insertOne).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith('edit.refused_read_only');
  });

  it('refuses a connection whose profile was deleted', async () => {
    const { client, insertOne } = insertClient();
    const { service } = makeService(undefined, client);
    await expect(service.insert({ a: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(insertOne).not.toHaveBeenCalled();
  });

  it('writes on a writable connection', async () => {
    const { client, insertOne } = insertClient();
    const { service } = makeService({ readOnly: false }, client);
    await expect(service.insert({ a: 1 })).resolves.toEqual({ acknowledged: true });
    expect(insertOne).toHaveBeenCalledOnce();
  });

  it('maps server refusals and logs only their code', async () => {
    const refusal = Object.assign(new Error('E11000 duplicate key { email: "ada@example.com" }'), {
      code: 11000,
      errmsg: 'E11000 duplicate key { email: "ada@example.com" }',
    });
    const { client } = insertClient(Promise.reject(refusal));
    const { service, logger } = makeService({ readOnly: false }, client);
    await expect(service.insert({ a: 1 })).rejects.toMatchObject({ code: 'WRITE_REFUSED' });
    expect(logger.info).toHaveBeenCalledWith('edit.refused', {
      operation: 'test_insert',
      code: 'WRITE_REFUSED',
      cause: 11000,
    });
    const logged = JSON.stringify([
      vi.mocked(logger.info).mock.calls,
      vi.mocked(logger.warn).mock.calls,
    ]);
    expect(logged).not.toContain('ada@example.com');
  });
});

/** A client answering `hello`, `listCollections` and the cluster's `config.collections`. */
function infoClient({
  hello = { maxWireVersion: 25 } as Document,
  entry = { name: 'orders', type: 'collection', options: {} } as Document | null,
  shardEntry = null as Document | null | Error,
}) {
  const command = vi.fn(() => Promise.resolve(hello));
  const findOne = vi.fn(() =>
    shardEntry instanceof Error ? Promise.reject(shardEntry) : Promise.resolve(shardEntry),
  );
  const listCollections = vi.fn(() => ({
    toArray: () => Promise.resolve(entry ? [entry] : []),
  }));
  const client = {
    db: () => ({ command, listCollections, collection: () => ({ findOne }) }),
  } as unknown as MongoClient;
  return { client, findOne };
}

describe('WriteService.targetInfo', () => {
  it('describes a plain collection on a modern server', async () => {
    const { client, findOne } = infoClient({});
    const { service } = makeService({ readOnly: true }, client);
    await expect(service.targetInfo(TARGET)).resolves.toEqual({
      type: 'collection',
      capped: false,
      shardKey: [],
      documentEdits: true,
    });
    // Not a mongos: the sharding metadata is not read.
    expect(findOne).not.toHaveBeenCalled();
  });

  it('reports capped collections and servers older than 5.0', async () => {
    const { client } = infoClient({
      hello: { maxWireVersion: 9 },
      entry: { name: 'log', type: 'collection', options: { capped: true, size: 4096 } },
    });
    const { service } = makeService({ readOnly: false }, client);
    await expect(service.targetInfo(TARGET)).resolves.toMatchObject({
      capped: true,
      documentEdits: false,
    });
  });

  it('reads the shard key through a mongos', async () => {
    const { client, findOne } = infoClient({
      hello: { maxWireVersion: 25, msg: 'isdbgrid' },
      shardEntry: { _id: 'shop.orders', key: { region: 1, _id: 'hashed' } },
    });
    const { service } = makeService({ readOnly: false }, client);
    await expect(service.targetInfo(TARGET)).resolves.toMatchObject({
      shardKey: ['region', '_id'],
    });
    expect(findOne).toHaveBeenCalledWith({ _id: 'shop.orders' }, expect.anything());
  });

  it('looks up a time-series shard key under its buckets', async () => {
    const { client, findOne } = infoClient({
      hello: { maxWireVersion: 25, msg: 'isdbgrid' },
      entry: { name: 'readings', type: 'timeseries', options: {} },
      shardEntry: { _id: 'shop.system.buckets.readings', key: { meta: 1 } },
    });
    const { service } = makeService({ readOnly: false }, client);
    await expect(service.targetInfo({ ...TARGET, collection: 'readings' })).resolves.toMatchObject({
      type: 'timeseries',
      shardKey: ['meta'],
    });
    expect(findOne).toHaveBeenCalledWith(
      { _id: 'shop.system.buckets.readings' },
      expect.anything(),
    );
  });

  it('treats unsplittable and missing metadata as unsharded', async () => {
    for (const shardEntry of [null, { _id: 'shop.orders', key: { _id: 1 }, unsplittable: true }]) {
      const { client } = infoClient({ hello: { maxWireVersion: 25, msg: 'isdbgrid' }, shardEntry });
      const { service } = makeService({ readOnly: false }, client);
      await expect(service.targetInfo(TARGET)).resolves.toMatchObject({ shardKey: [] });
    }
  });

  it('reports an unknown shard key when the metadata may not be read', async () => {
    const { client } = infoClient({
      hello: { maxWireVersion: 25, msg: 'isdbgrid' },
      shardEntry: Object.assign(new Error('not authorized'), { code: 13 }),
    });
    const { service } = makeService({ readOnly: false }, client);
    await expect(service.targetInfo(TARGET)).resolves.toMatchObject({ shardKey: null });
  });

  it('says when the collection no longer exists', async () => {
    const { client } = infoClient({ entry: null });
    const { service } = makeService({ readOnly: false }, client);
    await expect(service.targetInfo(TARGET)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
