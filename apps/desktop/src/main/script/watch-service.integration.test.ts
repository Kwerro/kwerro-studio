// SPDX-License-Identifier: GPL-3.0-or-later

import { MongoClient, type Document } from 'mongodb';
import type { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcParsedRequest, WatchEvents } from '@burrowly/shared';
import { makeLogger } from '../connections/test-helpers';
import type { Logger } from '../logger';
import { startMongod, startReplSet } from '../test-mongod';
import { WatchService, type WatchServiceOptions } from './watch-service';

/*
 * Change streams against a real replica set: events and their types,
 * options, Stop and every other way a stream ends (time limit, dropped
 * collection, disconnect), the cap on open streams and on waiting events,
 * shortened large events, refusals, only reads sent, and no logging of
 * events.
 */

const CONNECTION_ID = '11111111-1111-4111-8111-111111111111';
const SECRET = 'ann@example.com';

let replSet: MongoMemoryReplSet;
let standalone: MongoMemoryServer;
/** Seeds and changes data; its commands are not recorded. */
let writer: MongoClient;
/** The client streams run on, with every command recorded. */
let client: MongoClient;
let standaloneClient: MongoClient;
const sent: { name: string; command: Document }[] = [];
const services: WatchService[] = [];

beforeAll(async () => {
  [replSet, standalone] = await Promise.all([startReplSet(), startMongod()]);
  writer = new MongoClient(replSet.getUri());
  client = new MongoClient(replSet.getUri(), { monitorCommands: true });
  client.on('commandStarted', (event) =>
    sent.push({ name: event.commandName, command: event.command }),
  );
  standaloneClient = new MongoClient(standalone.getUri());
  await Promise.all([writer.connect(), client.connect(), standaloneClient.connect()]);
}, 180_000);

afterAll(async () => {
  await Promise.all([writer?.close(), client?.close(), standaloneClient?.close()]);
  await Promise.all([replSet?.stop(), standalone?.stop()]);
});

beforeEach(async () => {
  await writer.db('watch').dropDatabase();
  await writer.db('watch').createCollection('people');
  await writer.db('watch').createCollection('orders');
  sent.length = 0;
});

afterEach(() => {
  for (const service of services.splice(0)) service.stopAll();
});

function watches(options: Partial<WatchServiceOptions> & { logger?: Logger } = {}) {
  const batches: WatchEvents[] = [];
  const service = new WatchService({
    sessions: { client: () => client },
    logger: options.logger ?? makeLogger(),
    send: (events) => batches.push(events),
    batchIntervalMs: 50,
    ...options,
  });
  services.push(service);
  const events = () =>
    batches.flatMap((batch) => batch.events.map(({ event }) => JSON.parse(event) as Document));
  const ended = () => batches.find((batch) => batch.ended)?.ended;
  return { service, batches, events, ended };
}

function request(
  statement: string,
  connectionId = CONNECTION_ID,
): IpcParsedRequest<'script:watch-start'> {
  return { connectionId, database: 'watch', collection: 'people', statement };
}

/** Waits until a condition holds, failing after a few seconds. */
async function until(condition: () => boolean, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe('WatchService', () => {
  it('pushes a collection’s changes in canonical Extended JSON, filtered by its pipeline', async () => {
    const { service, events } = watches();
    await service.start(
      request('db.people.watch([{ $match: { operationType: { $ne: "delete" } } }])'),
    );
    const people = writer.db('watch').collection('people');
    await people.insertOne({ _id: 1, n: 1 } as Document);
    await people.updateOne({ _id: 1 } as Document, { $set: { n: 2 } });
    await people.deleteOne({ _id: 1 } as Document);
    await writer.db('watch').collection('orders').insertOne({ total: 5 });
    await until(() => events().length >= 2);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(events().map((event) => String(event['operationType']))).toEqual(['insert', 'update']);
    expect(events()[0]).toMatchObject({
      ns: { db: 'watch', coll: 'people' },
      fullDocument: { _id: { $numberInt: '1' }, n: { $numberInt: '1' } },
    });
  });

  it('watches the whole database with db.watch, with its options', async () => {
    const { service, events } = watches();
    await service.start(request('db.watch([], { fullDocument: "updateLookup" })'));
    await writer
      .db('watch')
      .collection('orders')
      .insertOne({ _id: 7, total: 5 } as Document);
    await writer
      .db('watch')
      .collection('orders')
      .updateOne({ _id: 7 } as Document, { $set: { total: 6 } });
    await until(() => events().length >= 2);
    expect(events()[1]).toMatchObject({
      operationType: 'update',
      fullDocument: { total: { $numberInt: '6' } },
    });
    const opened = sent.find((command) => command.name === 'aggregate')?.command;
    expect(opened?.['aggregate']).toBe(1);
    expect(JSON.stringify(opened?.['pipeline'])).toContain('updateLookup');
  });

  it('stops on Stop, closing its cursor, and sends nothing after', async () => {
    const { service, batches, events, ended } = watches();
    const { streamId } = await service.start(request('db.people.watch()'));
    expect(service.stop(streamId)).toEqual({ stopped: true });
    expect(service.stop(streamId)).toEqual({ stopped: false });
    expect(ended()).toEqual({ reason: 'stopped' });
    expect(service.openCount).toBe(0);
    await until(() => sent.some((command) => command.name === 'killCursors'));
    const after = batches.length;
    await writer.db('watch').collection('people').insertOne({ late: true });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(batches.length).toBe(after);
    expect(events()).toEqual([]);
  });

  it('opens at most four streams per connection', async () => {
    const { service } = watches();
    for (let i = 0; i < 4; i += 1) await service.start(request('db.people.watch()'));
    await expect(service.start(request('db.people.watch()'))).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    // Another connection has its own four.
    await service.start(request('db.people.watch()', '22222222-2222-4222-8222-222222222222'));
    expect(service.openCount).toBe(5);
  });

  it('stops by itself at its time limit', async () => {
    const { service, ended } = watches({ maxDurationMs: 300 });
    await service.start(request('db.people.watch()'));
    await until(() => ended() !== undefined);
    expect(ended()).toEqual({ reason: 'timeLimit' });
    expect(service.openCount).toBe(0);
  });

  it('ends when its collection is dropped', async () => {
    const { service, ended, events } = watches();
    await service.start(request('db.people.watch()'));
    await writer.db('watch').collection('people').drop();
    await until(() => ended() !== undefined);
    expect(ended()).toEqual({ reason: 'invalidated' });
    expect(events().map((event) => String(event['operationType']))).toContain('invalidate');
  });

  it('ends with the connection', async () => {
    const { service, ended } = watches();
    await service.start(request('db.people.watch()'));
    service.forgetConnection(CONNECTION_ID);
    expect(ended()).toEqual({ reason: 'disconnected' });
  });

  it('shortens an event too large to send whole', async () => {
    const { service, batches } = watches();
    await service.start(request('db.people.watch()'));
    await writer
      .db('watch')
      .collection('people')
      .insertOne({ _id: 'big', payload: 'x'.repeat(1_200_000) } as Document);
    await until(() => batches.some((batch) => batch.events.length > 0));
    const [first] = batches.flatMap((batch) => batch.events);
    expect(first?.shortened).toBe(true);
    const event = JSON.parse(first?.event ?? '{}') as Document;
    expect(event).toMatchObject({ operationType: 'insert', documentKey: { _id: 'big' } });
    expect(event).not.toHaveProperty('fullDocument');
  });

  it('drops the oldest waiting events past its cap, and counts them', async () => {
    const { service, batches } = watches({ maxPending: 5, batchIntervalMs: 2_000 });
    await service.start(request('db.people.watch()'));
    await writer
      .db('watch')
      .collection('people')
      .insertMany(Array.from({ length: 20 }, (_, n) => ({ n })));
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    service.stopAll();
    const sentEvents = batches.flatMap((batch) => batch.events);
    const dropped = batches.reduce((sum, batch) => sum + batch.dropped, 0);
    expect(sentEvents.length).toBeLessThanOrEqual(5);
    expect(sentEvents.length + dropped).toBe(20);
    // The newest are kept.
    expect(JSON.parse(sentEvents.at(-1)?.event ?? '{}')).toMatchObject({
      fullDocument: { n: { $numberInt: '19' } },
    });
  });

  it('refuses a standalone server, saying why', async () => {
    const service = new WatchService({
      sessions: { client: () => standaloneClient },
      logger: makeLogger(),
      send: () => undefined,
    });
    services.push(service);
    await expect(service.start(request('db.people.watch()'))).rejects.toMatchObject({
      code: 'INVALID_QUERY',
      message: expect.stringContaining('replica set') as string,
    });
    expect(service.openCount).toBe(0);
  });

  it('refuses statements that are not a watch, or pipelines that write, sending nothing', async () => {
    const { service } = watches();
    for (const statement of [
      'db.people.find()',
      'db.people.watch([{ $out: "copy" }])',
      'db.people.watch([{ $match: { a: } }])',
    ]) {
      await expect(service.start(request(statement))).rejects.toMatchObject({
        code: 'INVALID_QUERY',
      });
    }
    expect(sent).toEqual([]);
  });

  it('sends nothing but reads, and logs no events or values', async () => {
    const logger = makeLogger();
    const { service, events } = watches({ logger });
    const { streamId } = await service.start(request('db.people.watch()'));
    await writer.db('watch').collection('people').insertOne({ email: SECRET });
    await until(() => events().length > 0);
    service.stop(streamId);
    await until(() => sent.some((command) => command.name === 'killCursors'));
    for (const { name } of sent) {
      expect(['aggregate', 'getMore', 'killCursors', 'endSessions', 'hello', 'ping']).toContain(
        name,
      );
    }
    const logged = JSON.stringify(
      [logger.debug, logger.info, logger.warn, logger.error].flatMap(
        (method) => vi.mocked(method).mock.calls,
      ),
    );
    expect(logged).toContain('watch.started');
    expect(logged).toContain('watch.ended');
    expect(logged).not.toContain(SECRET);
  });
});
