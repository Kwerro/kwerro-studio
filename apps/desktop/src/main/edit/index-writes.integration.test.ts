// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { Int32, Long, MongoClient, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { indexBuilds } from '@burrowly/core';
import type { IndexChange, IndexSpec } from '@burrowly/shared';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { OpsService } from '../ops/ops-service';
import { startMongod } from '../test-mongod';
import { WriteService, type WriteServiceOptions } from './write-service';

/*
 * The index dialog's changes against a real mongod: every kind of index and
 * option, sent with its types; drops confirmed by name; hide, show and TTL
 * through collMod; previews that send no write; read-only connections and
 * views refused with nothing sent; Stop aborting a build held by a failpoint;
 * and no names or values in the logs. `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000009';
const SECRET = 'ann@example.com';

let server: MongoMemoryServer;
let client: MongoClient;
const sent: { name: string; command: Document }[] = [];

beforeAll(async () => {
  server = await startMongod({ instance: { args: ['--setParameter', 'enableTestCommands=1'] } });
  client = new MongoClient(server.getUri(), { monitorCommands: true });
  client.on('commandStarted', (event) =>
    sent.push({ name: event.commandName, command: event.command }),
  );
  await client.connect();
}, 180_000);

afterAll(async () => {
  await client.close();
  await server.stop();
});

const db = () => client.db('ix');
const WRITE_COMMANDS = new Set(['createIndexes', 'dropIndexes', 'collMod', 'insert', 'drop']);
const writesSent = () => sent.filter((command) => WRITE_COMMANDS.has(command.name));

beforeEach(async () => {
  await db().dropDatabase();
  await db()
    .collection<{ _id: number } & Document>('people')
    .insertMany(
      Array.from({ length: 10 }, (_, i) => ({
        _id: i,
        n: i,
        email: `${i}${SECRET}`,
        at: new Date(),
      })),
    );
  sent.length = 0;
});

function writes(options: { readOnly?: () => boolean } & Partial<WriteServiceOptions> = {}) {
  const logger = makeLogger();
  const profiles = {
    profile: vi.fn(() => Promise.resolve({ readOnly: options.readOnly?.() ?? false })),
  } as unknown as WriteServiceOptions['profiles'];
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  return { service: new WriteService({ profiles, operations, logger, ...options }), logger };
}

const preview = (service: WriteService, change: IndexChange, collection = 'people') =>
  service.indexPreview({ connectionId: CONNECTION_ID, database: 'ix', collection, change });

const run = (service: WriteService, previewId: string, confirmation?: string) =>
  service.indexRun({
    previewId,
    requestId: randomUUID(),
    ...(confirmation !== undefined && { confirmation }),
  });

const create = async (service: WriteService, spec: IndexSpec) =>
  run(service, (await preview(service, { kind: 'create', spec })).previewId);

const indexes = async (): Promise<Document[]> =>
  (await db().collection('people').listIndexes().toArray()) as Document[];
const indexNamed = async (name: string) =>
  (await indexes()).find((index) => index['name'] === name);

describe('index changes: create', () => {
  it('previews a build without writing, then builds exactly it', async () => {
    const { service } = writes();
    const shown = await preview(service, {
      kind: 'create',
      spec: {
        keys: [
          { field: 'n', kind: '1' },
          { field: 'email', kind: '-1' },
        ],
        unique: true,
      },
    });
    expect(shown).toMatchObject({
      kind: 'create',
      name: 'n_1_email_-1',
      statement: 'db.people.createIndex({ n: 1, email: -1 }, { unique: true })',
      documents: 10,
      notes: ['indexBuild', 'uniqueMayFail'],
      confirm: { by: 'click' },
    });
    expect(writesSent()).toEqual([]);
    expect(await run(service, shown.previewId)).toEqual({
      name: 'n_1_email_-1',
      change: 'created',
    });
    const built = await indexNamed('n_1_email_-1');
    expect(built).toMatchObject({ unique: true });
    // Keys keep their order and their numbers.
    expect(Object.entries(built?.['key'] as Document)).toEqual([
      ['n', 1],
      ['email', -1],
    ]);
    const [command] = writesSent();
    expect(command?.command['comment']).toMatch(/^burrowly-index:/);
    expect(command?.command['maxTimeMS']).toBe(60 * 60_000);
  });

  it('builds every kind of index, with every option sent with its type', async () => {
    const { service } = writes();
    await db()
      .collection('people')
      .updateMany(
        {},
        {
          $set: {
            tags: ['a', 'b'],
            place: { type: 'Point', coordinates: [1, 2] },
            body: 'hello world',
          },
        },
      );
    const specs: IndexSpec[] = [
      { keys: [{ field: 'tags', kind: '1' }] },
      {
        keys: [{ field: 'body', kind: 'text' }],
        weights: '{ body: 5 }',
        defaultLanguage: 'english',
      },
      { keys: [{ field: 'place', kind: '2dsphere' }] },
      { keys: [{ field: 'n', kind: 'hashed' }] },
      { keys: [{ field: '$**', kind: '1' }], wildcardProjection: '{ email: 0 }' },
      { keys: [{ field: 'at', kind: '1' }], expireAfterSeconds: 3600 },
      {
        keys: [{ field: 'email', kind: '1' }],
        name: 'by_email',
        sparse: true,
        hidden: true,
        collation: '{ locale: "fr", strength: 2 }',
      },
      {
        keys: [{ field: 'n', kind: '-1' }],
        partialFilterExpression: '{ n: { $gt: NumberLong(3) } }',
      },
    ];
    for (const spec of specs) await create(service, spec);
    const all = await indexes();
    const of = (name: string) => all.find((index) => index['name'] === name);
    expect(of('tags_1')).toBeDefined();
    expect(of('body_text')).toMatchObject({ weights: { body: 5 }, default_language: 'english' });
    expect(of('place_2dsphere')?.['key']).toEqual({ place: '2dsphere' });
    expect(of('n_hashed')?.['key']).toEqual({ n: 'hashed' });
    expect(of('$**_1')).toMatchObject({ wildcardProjection: { email: 0 } });
    expect(of('at_1')).toMatchObject({ expireAfterSeconds: 3600 });
    expect(of('by_email')).toMatchObject({
      sparse: true,
      hidden: true,
      collation: { locale: 'fr', strength: 2 },
    });
    // The partial filter's Int64 reached the server as an Int64.
    const created = sent.filter((command) => command.name === 'createIndexes').at(-1);
    const index = (created?.command['indexes'] as Document[])[0];
    const partial = index?.['partialFilterExpression'] as Document;
    expect((partial['n'] as Document)['$gt']).toBeInstanceOf(Long);
    expect(index?.['key']).toBeInstanceOf(Map);
  });

  it('says when an index of that name or those keys exists, and shows the server’s refusal', async () => {
    const { service } = writes();
    await create(service, { keys: [{ field: 'n', kind: '1' }] });
    const again = await preview(service, {
      kind: 'create',
      spec: { keys: [{ field: 'n', kind: '1' }], name: 'other' },
    });
    expect(again.notes).toContain('indexExists');
    // Same keys under another name: the server refuses, and says why.
    await expect(run(service, again.previewId)).rejects.toMatchObject({
      code: 'WRITE_REFUSED',
      message: expect.stringContaining('The server refused this index change') as unknown,
    });
  });

  it('refuses an index that is wrong for every server before anything is sent', async () => {
    const { service } = writes();
    await expect(
      preview(service, {
        kind: 'create',
        spec: { keys: [{ field: 'n', kind: 'hashed' }], unique: true },
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_QUERY',
      message: expect.stringContaining('hashedUnique') as unknown,
    });
    await expect(
      preview(service, {
        kind: 'create',
        spec: { keys: [{ field: 'n', kind: '1' }], partialFilterExpression: '{ n: ' },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' });
    expect(writesSent()).toEqual([]);
  });

  it('refuses a view, which has no indexes, with nothing sent', async () => {
    await db().createCollection('recent', { viewOn: 'people', pipeline: [] });
    sent.length = 0;
    const { service } = writes();
    await expect(
      preview(service, { kind: 'create', spec: { keys: [{ field: 'n', kind: '1' }] } }, 'recent'),
    ).rejects.toMatchObject({
      code: 'INVALID_QUERY',
      message: 'A view has no indexes of its own.',
    });
    expect(writesSent()).toEqual([]);
  });

  it('stops a build on the server, leaving no index', async () => {
    const admin = client.db('admin');
    await admin.command({ configureFailPoint: 'hangAfterStartingIndexBuild', mode: 'alwaysOn' });
    try {
      const { service } = writes();
      const shown = await preview(service, {
        kind: 'create',
        spec: { keys: [{ field: 'held', kind: '1' }] },
      });
      const requestId = randomUUID();
      // The outcome is awaited from the start: the build may end while Stop is still waiting on killOp.
      const stopped = expect(
        service.indexRun({ previewId: shown.previewId, requestId }),
      ).rejects.toMatchObject({ code: 'CANCELLED' });
      await new Promise((resolve) => setTimeout(resolve, 500));
      await service.cancel(requestId);
      await stopped;
    } finally {
      await admin.command({ configureFailPoint: 'hangAfterStartingIndexBuild', mode: 'off' });
    }
    // The build was aborted, not left to finish: wait until it is gone from the server.
    await expect
      .poll(async () => {
        const [building] = await client
          .db('admin')
          .aggregate([
            { $currentOp: { allUsers: true } },
            { $match: { 'command.createIndexes': 'people' } },
          ])
          .toArray();
        return building === undefined;
      })
      .toBe(true);
    expect((await indexes()).map((index) => String(index['name']))).not.toContain('held_1');
  });
});

describe('index changes: build progress', () => {
  it('finds its own build among current operations, by its request id, and stops it there', async () => {
    const admin = client.db('admin');
    const logger = makeLogger();
    const ops = new OpsService({
      operations: new ReadOperations({ sessions: { client: () => client }, logger }),
      logger,
    });
    const builds = async () =>
      indexBuilds(
        (
          await ops.current({
            requestId: randomUUID(),
            connectionId: CONNECTION_ID,
            filter: { indexBuildsOn: { database: 'ix', collection: 'people' } },
          })
        ).operations,
      );
    await admin.command({ configureFailPoint: 'hangAfterStartingIndexBuild', mode: 'alwaysOn' });
    const { service } = writes();
    const requestId = randomUUID();
    try {
      const shown = await preview(service, {
        kind: 'create',
        spec: { keys: [{ field: 'held', kind: '1' }] },
      });
      const stopped = expect(
        service.indexRun({ previewId: shown.previewId, requestId }),
      ).rejects.toMatchObject({ code: 'CANCELLED' });
      await expect.poll(async () => (await builds()).length).toBe(1);
      const [build] = await builds();
      expect(build).toMatchObject({ names: ['held_1'], requestId });
      // What the UI's Stop sends for its own build.
      await service.cancel(requestId);
      await stopped;
    } finally {
      await admin.command({ configureFailPoint: 'hangAfterStartingIndexBuild', mode: 'off' });
    }
    await expect.poll(async () => (await builds()).length).toBe(0);
    expect((await indexes()).map((index) => String(index['name']))).not.toContain('held_1');
  });
});

describe('index changes: drop, hide, show and TTL', () => {
  it('drops only with the index’s name typed, and only that index', async () => {
    const { service } = writes();
    await create(service, { keys: [{ field: 'n', kind: '1' }], unique: true });
    await create(service, { keys: [{ field: 'email', kind: '1' }] });
    sent.length = 0;
    const shown = await preview(service, { kind: 'drop', name: 'n_1' });
    expect(shown).toMatchObject({
      statement: 'db.people.dropIndex("n_1")',
      notes: ['noUndo', 'dropsUnique'],
      confirm: { by: 'name', name: 'n_1' },
    });
    await expect(run(service, shown.previewId)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(run(service, shown.previewId, 'email_1')).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    expect(writesSent()).toEqual([]);
    expect(await run(service, shown.previewId, 'n_1')).toEqual({ name: 'n_1', change: 'dropped' });
    expect((await indexes()).map((index) => String(index['name'])).sort()).toEqual([
      '_id_',
      'email_1',
    ]);
    expect(writesSent().map(({ command }) => String(command['index']))).toEqual(['n_1']);
  });

  it('refuses an index that does not exist, and the _id index', async () => {
    const { service } = writes();
    for (const change of [
      { kind: 'drop', name: 'missing' },
      { kind: 'hide', name: 'missing' },
      { kind: 'ttl', name: 'missing', seconds: 5 },
      { kind: 'drop', name: '_id_' },
      { kind: 'hide', name: '_id_' },
      { kind: 'ttl', name: '_id_', seconds: 5 },
    ] as IndexChange[]) {
      await expect(preview(service, change)).rejects.toMatchObject({ code: 'INVALID_QUERY' });
    }
    expect(writesSent()).toEqual([]);
  });

  it('hides an index and shows it again', async () => {
    const { service } = writes();
    await create(service, { keys: [{ field: 'n', kind: '1' }] });
    const hide = await preview(service, { kind: 'hide', name: 'n_1' });
    expect(hide).toMatchObject({ statement: 'db.people.hideIndex("n_1")', notes: ['hiddenKept'] });
    expect(await run(service, hide.previewId)).toEqual({ name: 'n_1', change: 'hidden' });
    expect(await indexNamed('n_1')).toMatchObject({ hidden: true });
    const show = await preview(service, { kind: 'unhide', name: 'n_1' });
    expect(await run(service, show.previewId)).toEqual({ name: 'n_1', change: 'unhidden' });
    expect((await indexNamed('n_1'))?.['hidden']).toBeUndefined();
  });

  it('changes a TTL, says when it gets shorter, and adds one to a plain index', async () => {
    const { service } = writes();
    await create(service, { keys: [{ field: 'at', kind: '1' }], expireAfterSeconds: 3600 });
    const shorter = await preview(service, { kind: 'ttl', name: 'at_1', seconds: 60 });
    expect(shorter).toMatchObject({
      ttl: { from: 3600, to: 60 },
      notes: ['ttlShorter'],
      statement:
        'db.runCommand({ collMod: "people", index: { name: "at_1", expireAfterSeconds: 60 } })',
    });
    expect(await run(service, shorter.previewId)).toEqual({ name: 'at_1', change: 'ttlChanged' });
    expect(await indexNamed('at_1')).toMatchObject({ expireAfterSeconds: 60 });

    await create(service, { keys: [{ field: 'n', kind: '1' }] });
    const added = await preview(service, { kind: 'ttl', name: 'n_1', seconds: 120 });
    expect(added).toMatchObject({ ttl: { from: null, to: 120 }, notes: ['ttlAdded'] });
    await run(service, added.previewId);
    expect(await indexNamed('n_1')).toMatchObject({ expireAfterSeconds: 120 });

    await create(service, {
      keys: [
        { field: 'n', kind: '-1' },
        { field: 'email', kind: '1' },
      ],
    });
    await expect(
      preview(service, { kind: 'ttl', name: 'n_-1_email_1', seconds: 5 }),
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' });
  });
});

describe('index changes: read-only, expiry and logging', () => {
  it('refuses read-only connections at preview and at run, with nothing sent', async () => {
    let readOnly = true;
    const { service } = writes({ readOnly: () => readOnly });
    const change: IndexChange = { kind: 'create', spec: { keys: [{ field: 'n', kind: '1' }] } };
    await expect(preview(service, change)).rejects.toMatchObject({ code: 'READ_ONLY' });
    readOnly = false;
    const shown = await preview(service, change);
    readOnly = true;
    await expect(run(service, shown.previewId)).rejects.toMatchObject({ code: 'READ_ONLY' });
    expect(writesSent()).toEqual([]);
    expect(sent).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ name: 'createIndexes' })]),
    );
  });

  it('runs a preview once, and not after it expires', async () => {
    let now = 1_000;
    const { service } = writes({ now: () => now });
    const change: IndexChange = { kind: 'create', spec: { keys: [{ field: 'n', kind: '1' }] } };
    const first = await preview(service, change);
    await run(service, first.previewId);
    await expect(run(service, first.previewId)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    const late = await preview(service, { kind: 'hide', name: 'n_1' });
    now += 5 * 60_000;
    await expect(run(service, late.previewId)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(writesSent().filter(({ name }) => name === 'collMod')).toEqual([]);
  });

  it('logs the kind of change, never names, keys or values', async () => {
    const { service, logger } = writes();
    await create(service, {
      keys: [{ field: 'email', kind: '1' }],
      name: 'secret_index',
      partialFilterExpression: `{ email: "${SECRET}" }`,
    });
    await expect(preview(service, { kind: 'drop', name: `no-${SECRET}` })).rejects.toBeInstanceOf(
      Error,
    );
    const logged = JSON.stringify(
      [logger.debug, logger.info, logger.warn, logger.error].flatMap(
        (method) => vi.mocked(method).mock.calls,
      ),
    );
    expect(logged).toContain('edit.index_done');
    expect(logged).toContain('create');
    for (const hidden of [SECRET, 'secret_index', 'email', 'people']) {
      expect(logged).not.toContain(hidden);
    }
  });

  it('sends a TTL as a plain number, never as an Int32 or Int64 wrapper', async () => {
    const { service } = writes();
    await create(service, { keys: [{ field: 'at', kind: '1' }], expireAfterSeconds: 10 });
    const [command] = writesSent();
    const index = (command?.command['indexes'] as Document[])[0];
    expect(index?.['expireAfterSeconds']).toBe(10);
    expect(index?.['expireAfterSeconds']).not.toBeInstanceOf(Int32);
  });
});
