// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, Int32, Long, MongoClient, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { literalText, parseCanonical } from '@burrowly/core';
import { PRESERVE_TYPES } from '../browse/browse-service';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { startMongod } from '../test-mongod';
import { UndoJournal } from './undo-journal';
import { WriteService, type WriteServiceOptions } from './write-service';

/*
 * Session undo against a real mongod: each single-document change can be
 * taken back, unless the document changed since; deleted documents come back
 * with their types; the journal forgets a connection. `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000001';
const WRITE_COMMANDS = new Set(['insert', 'update', 'delete', 'findAndModify', 'bulkWrite']);

let server: MongoMemoryServer;
let client: MongoClient;
const sent: string[] = [];

beforeAll(async () => {
  server = await startMongod();
  client = new MongoClient(server.getUri(), { monitorCommands: true });
  client.on('commandStarted', (event) => sent.push(event.commandName));
  await client.connect();
}, 180_000);

afterAll(async () => {
  await client.close();
  await server.stop();
});

const docs = () => client.db('undo').collection<{ _id: unknown } & Document>('docs');

beforeEach(async () => {
  await docs().deleteMany({});
  sent.length = 0;
});

function writes(readOnly = { value: false }, journal = new UndoJournal()) {
  const logger = makeLogger();
  const profiles = {
    profile: vi.fn(() => Promise.resolve({ readOnly: readOnly.value })),
  } as unknown as WriteServiceOptions['profiles'];
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  return new WriteService({ profiles, operations, logger, journal });
}

const place = { connectionId: CONNECTION_ID, database: 'undo', collection: 'docs' };

async function stored(id: unknown): Promise<string> {
  const document = await docs().findOne({ _id: id } as Document, PRESERVE_TYPES);
  return BSON.EJSON.stringify(document, { relaxed: false });
}

/** Saves an edit made to the stored document's text, as the editor would. */
async function edit(service: WriteService, id: unknown, change: (text: string) => string) {
  const original = await stored(id);
  return service.updateDocument({
    ...place,
    original,
    edited: change(literalText(parseCanonical(original))),
    confirmIdChange: true,
  });
}

describe('undo against mongod', () => {
  it('takes back an edit, types included', async () => {
    await docs().insertOne({ _id: 1, n: new Int32(5), name: 'Ada' });
    const before = await stored(1);
    const service = writes();
    const { undoId } = await edit(service, 1, (text) =>
      text.replace('n: 5', 'n: NumberLong("6")').replace('"Ada"', '"Augusta"'),
    );
    expect((await docs().findOne({ _id: 1 } as Document, PRESERVE_TYPES))?.['n']).toBeInstanceOf(
      Long,
    );
    await expect(service.undo(undoId!)).resolves.toEqual({ outcome: 'undone' });
    expect(await stored(1)).toBe(before);
    // Undone once; the entry is gone.
    await expect(service.undo(undoId!)).resolves.toEqual({ outcome: 'expired' });
  });

  it('refuses to undo over a change made since, and leaves it in place', async () => {
    await docs().insertOne({ _id: 1, name: 'Ada' });
    const service = writes();
    const { undoId } = await edit(service, 1, (text) => text.replace('"Ada"', '"Augusta"'));
    await docs().updateOne({ _id: 1 } as Document, { $set: { name: 'Lady' } });
    await expect(service.undo(undoId!)).resolves.toEqual({ outcome: 'changed' });
    expect(await docs().findOne({ _id: 1 } as Document)).toMatchObject({ name: 'Lady' });
    expect(service.undoList(CONNECTION_ID).entries).toHaveLength(1);
  });

  it('takes back an _id change', async () => {
    await docs().insertOne({ _id: 1, a: 1 });
    const service = writes();
    const { undoId } = await edit(service, 1, (text) => text.replace('_id: 1', '_id: 2'));
    expect(await docs().find().toArray()).toEqual([{ _id: 2, a: 1 }]);
    await expect(service.undo(undoId!)).resolves.toEqual({ outcome: 'undone' });
    expect(await docs().find().toArray()).toEqual([{ _id: 1, a: 1 }]);
  });

  it('takes back an insert, unless the new document changed', async () => {
    const service = writes();
    const first = await service.insertDocument({ ...place, document: '{ _id: 1, a: 1 }' });
    await expect(service.undo(first.undoId)).resolves.toEqual({ outcome: 'undone' });
    expect(await docs().countDocuments()).toBe(0);
    const second = await service.insertDocument({ ...place, document: '{ _id: 2, a: 1 }' });
    await docs().updateOne({ _id: 2 } as Document, { $set: { a: 2 } });
    await expect(service.undo(second.undoId)).resolves.toEqual({ outcome: 'changed' });
    expect(await docs().countDocuments()).toBe(1);
  });

  it('puts a deleted document back with its types, unless its _id is taken again', async () => {
    await docs().insertOne({ _id: 1, n: Long.fromNumber(7), d: new Date(0) });
    const before = await stored(1);
    const service = writes();
    const deleted = await service.deleteDocument({ ...place, id: '1' });
    await expect(service.undo(deleted.undoId!)).resolves.toEqual({ outcome: 'undone' });
    expect(await stored(1)).toBe(before);

    const again = await service.deleteDocument({ ...place, id: '1' });
    await docs().insertOne({ _id: 1, other: true });
    await expect(service.undo(again.undoId!)).resolves.toEqual({ outcome: 'exists' });
    expect(await docs().findOne({ _id: 1 } as Document)).toEqual({ _id: 1, other: true });
  });

  it('says when the document is gone, and lists changes newest first', async () => {
    await docs().insertMany([
      { _id: 1, a: 1 },
      { _id: 2, a: 1 },
    ]);
    const service = writes();
    const one = await edit(service, 1, (text) => text.replace('a: 1', 'a: 2'));
    await edit(service, 2, (text) => text.replace('a: 1', 'a: 2'));
    expect(service.undoList(CONNECTION_ID).entries).toMatchObject([
      { kind: 'update', collection: 'docs', id: '2' },
      { kind: 'update', collection: 'docs', id: '1' },
    ]);
    await docs().deleteOne({ _id: 1 } as Document);
    await expect(service.undo(one.undoId!)).resolves.toEqual({ outcome: 'gone' });
    expect(service.undoList(CONNECTION_ID).entries).toHaveLength(1);
  });

  it('sends nothing on a read-only connection, and forgets a connection', async () => {
    await docs().insertOne({ _id: 1, a: 1 });
    const readOnly = { value: false };
    const service = writes(readOnly);
    const { undoId } = await edit(service, 1, (text) => text.replace('a: 1', 'a: 2'));
    readOnly.value = true;
    sent.length = 0;
    await expect(service.undo(undoId!)).rejects.toMatchObject({ code: 'READ_ONLY' });
    expect(sent.filter((name) => WRITE_COMMANDS.has(name))).toEqual([]);
    service.forgetConnection(CONNECTION_ID);
    expect(service.undoList(CONNECTION_ID).entries).toEqual([]);
    await expect(service.undo(undoId!)).resolves.toEqual({ outcome: 'expired' });
  });
});
