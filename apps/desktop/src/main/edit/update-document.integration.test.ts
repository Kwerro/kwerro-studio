// SPDX-License-Identifier: GPL-3.0-or-later

import {
  Binary,
  BSON,
  BSONRegExp,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  MongoClient,
  ObjectId,
  Timestamp,
  type Document,
} from 'mongodb';
import type { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { literalText, parseCanonical, type BsonDocument, type BsonValue } from '@burrowly/core';
import type { UpdateDocumentRequest } from '@burrowly/shared';
import { BrowseService, PRESERVE_TYPES } from '../browse/browse-service';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { startMongod, startReplSet } from '../test-mongod';
import { WriteService, type WriteServiceOptions } from './write-service';

/*
 * Saving edited documents against a real mongod: every BSON type keeps its
 * type, only changed paths are written, changes made meanwhile by others are
 * detected or kept, unusual field names, `_id` changes on a standalone server
 * and in a replica-set transaction, and read-only connections.
 * `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000001';
const WRITE_COMMANDS = new Set(['insert', 'update', 'delete', 'findAndModify', 'bulkWrite']);

let server: MongoMemoryServer;
let replSet: MongoMemoryReplSet;
let client: MongoClient;
let replClient: MongoClient;
const sent: string[] = [];

beforeAll(async () => {
  [server, replSet] = await Promise.all([startMongod(), startReplSet()]);
  client = new MongoClient(server.getUri(), { monitorCommands: true });
  client.on('commandStarted', (event) => sent.push(event.commandName));
  replClient = new MongoClient(replSet.getUri());
  await Promise.all([client.connect(), replClient.connect()]);
}, 180_000);

afterAll(async () => {
  await Promise.all([client.close(), replClient.close()]);
  await Promise.all([server.stop(), replSet.stop()]);
});

beforeEach(async () => {
  await client.db('edit').collection('docs').deleteMany({});
  await replClient.db('edit').collection('docs').deleteMany({});
  sent.length = 0;
});

function services(live: MongoClient, readOnly = false) {
  const logger = makeLogger();
  const profiles = {
    profile: vi.fn(() => Promise.resolve({ readOnly })),
  } as unknown as WriteServiceOptions['profiles'];
  const operations = new ReadOperations({ sessions: { client: () => live }, logger });
  return {
    writes: new WriteService({ profiles, operations, logger }),
    browse: new BrowseService({ sessions: { client: () => live }, logger, operations }),
    logger,
  };
}

/** Test documents use numbers and strings as `_id`. */
const docs = (live = client) => live.db('edit').collection<{ _id: unknown } & Document>('docs');

/** The document as the renderer receives it: canonical Extended JSON from browse:find. */
async function read(browse: BrowseService, idText: string): Promise<string> {
  const { documents } = await browse.find({
    requestId: crypto.randomUUID(),
    connectionId: CONNECTION_ID,
    database: 'edit',
    collection: 'docs',
    sort: [],
    skip: 0,
    limit: 1,
    query: { filter: `{ _id: ${idText} }`, projection: '' },
  });
  const [document] = documents;
  if (!document) throw new Error('not found');
  return document;
}

/** The edited text, as the editor would send it after the user's changes. */
function edit(original: string, change: (document: BsonDocument) => void): string {
  const document = parseCanonical(original) as BsonDocument;
  change(document);
  return literalText(document);
}

function setField(document: BsonDocument, name: string, value: BsonValue): void {
  const at = document.fields.findIndex(([key]) => key === name);
  if (at === -1) document.fields.push([name, value]);
  else document.fields[at] = [name, value];
}

const request = (original: string, edited: string, extra: Partial<UpdateDocumentRequest> = {}) => ({
  connectionId: CONNECTION_ID,
  database: 'edit',
  collection: 'docs',
  original,
  edited,
  confirmIdChange: false,
  ...extra,
});

/** Every BSON type the driver can write, with the class it must come back as. */
function everyType(): { _id: unknown } & Document {
  return {
    _id: 1,
    int32: new Int32(7),
    int64: Long.fromString('5'),
    double: new Double(5),
    decimal: Decimal128.fromString('1.10'),
    date: new Date(1_700_000_000_123),
    oid: new ObjectId('65f0a1b2c3d4e5f6a7b8c9d0'),
    bin: new Binary(Buffer.from([1, 2, 3]), 0x80),
    regex: new BSONRegExp('^a', 'imx'),
    ts: new Timestamp({ t: 1_700_000_000, i: 7 }),
    min: new MinKey(),
    max: new MaxKey(),
    nested: { list: [new Int32(1), Long.fromString('2'), new Double(3)], flag: true },
    text: 'hello',
  };
}

async function stored(live = client, id: unknown = 1): Promise<string> {
  const document = await docs(live).findOne({ _id: id } as Document, PRESERVE_TYPES);
  return BSON.EJSON.stringify(document, { relaxed: false });
}

describe('updateDocument against mongod', () => {
  it('keeps every BSON type when another field is edited', async () => {
    await docs().insertOne(everyType());
    const before = await stored();
    const { writes, browse } = services(client);
    const original = await read(browse, '1');
    const edited = edit(original, (document) =>
      setField(document, 'text', { type: 'string', value: 'changed' }),
    );
    await expect(writes.updateDocument(request(original, edited))).resolves.toMatchObject({
      outcome: 'saved',
    });
    expect(await stored()).toBe(before.replace('"hello"', '"changed"'));
  });

  it('writes each type exactly when values are retyped in the editor', async () => {
    await docs().insertOne({ _id: 1, a: 1, b: 2, c: 3 });
    const { writes, browse } = services(client);
    const original = await read(browse, '1');
    const edited = literalText(parseCanonical(original)).replace(
      /a: 1,\n {2}b: 2,\n {2}c: 3/,
      'a: NumberLong("9007199254740993"),\n  b: 2.0,\n  c: NumberDecimal("3.000")',
    );
    await writes.updateDocument(request(original, edited));
    const after = await docs().findOne({ _id: 1 } as Document, PRESERVE_TYPES);
    expect(after?.['a']).toBeInstanceOf(Long);
    expect(String(after?.['a'])).toBe('9007199254740993');
    expect(after?.['b']).toBeInstanceOf(Double);
    expect(String(after?.['c'])).toBe('3.000');
  });

  it('writes only the paths that changed, with $set and $unset', async () => {
    await docs().insertOne({ _id: 1, a: { b: 1, c: 2 }, list: [1, 2, 3], gone: true, keep: 'k' });
    const { writes, browse } = services(client);
    const original = await read(browse, '1');
    const updates: Document[] = [];
    const listener = (event: { commandName: string; command: Document }) => {
      if (event.commandName === 'update') updates.push(event.command);
    };
    client.on('commandStarted', listener);
    const edited = literalText(parseCanonical(original))
      .replace('c: 2', 'c: 20')
      .replace(/list: \[\n\s+1,\n\s+2,\n\s+3\n\s+\]/, 'list: [1, 2]')
      .replace(/ {2}gone: true,\n/, '')
      .replace('keep: "k"', 'keep: "k",\n  added: [{ x: 1 }]');
    await writes.updateDocument(request(original, edited));
    client.off('commandStarted', listener);
    const update = (updates[0]?.['updates'] as Document[])[0]?.['u'] as Document;
    expect(Object.keys(update['$set'] as Document).sort()).toEqual(['a.c', 'added', 'list']);
    expect(Object.keys(update['$unset'] as Document)).toEqual(['gone']);
    expect(await docs().findOne({ _id: 1 } as Document)).toEqual({
      _id: 1,
      a: { b: 1, c: 20 },
      list: [1, 2],
      keep: 'k',
      added: [{ x: 1 }],
    });
  });

  it('changes array items in place', async () => {
    await docs().insertOne({ _id: 1, items: [{ n: 1 }, { n: 2 }] });
    const { writes, browse } = services(client);
    const original = await read(browse, '1');
    const edited = literalText(parseCanonical(original)).replace('n: 2', 'n: 3');
    await writes.updateDocument(request(original, edited));
    expect(await docs().findOne({ _id: 1 } as Document)).toEqual({
      _id: 1,
      items: [{ n: 1 }, { n: 3 }],
    });
  });

  it('refuses to overwrite a field someone else changed, and says so', async () => {
    await docs().insertOne({ _id: 1, name: 'Ada', age: 36 });
    const { writes, browse } = services(client);
    const original = await read(browse, '1');
    await docs().updateOne({ _id: 1 } as Document, { $set: { name: 'Augusta' } });
    const edited = literalText(parseCanonical(original)).replace('"Ada"', '"Countess"');
    await expect(writes.updateDocument(request(original, edited))).resolves.toEqual({
      outcome: 'conflict',
    });
    expect(await docs().findOne({ _id: 1 } as Document)).toMatchObject({ name: 'Augusta' });
  });

  it('detects a change of type alone, which $eq would miss', async () => {
    await docs().insertOne({ _id: 1, n: new Int32(1), other: 1 });
    const { writes, browse } = services(client);
    const original = await read(browse, '1');
    await docs().updateOne({ _id: 1 } as Document, { $set: { n: new Double(1) } });
    const edited = literalText(parseCanonical(original)).replace('n: 1', 'n: 2');
    await expect(writes.updateDocument(request(original, edited))).resolves.toEqual({
      outcome: 'conflict',
    });
  });

  it('keeps changes others made to other fields', async () => {
    await docs().insertOne({ _id: 1, name: 'Ada', age: 36 });
    const { writes, browse } = services(client);
    const original = await read(browse, '1');
    await docs().updateOne({ _id: 1 } as Document, { $set: { age: 37, city: 'London' } });
    const edited = literalText(parseCanonical(original)).replace('"Ada"', '"Countess"');
    await expect(writes.updateDocument(request(original, edited))).resolves.toMatchObject({
      outcome: 'saved',
    });
    expect(await docs().findOne({ _id: 1 } as Document)).toEqual({
      _id: 1,
      name: 'Countess',
      age: 37,
      city: 'London',
    });
  });

  it('notices an added field someone else added first', async () => {
    await docs().insertOne({ _id: 1 });
    const { writes, browse } = services(client);
    const original = await read(browse, '1');
    await docs().updateOne({ _id: 1 } as Document, { $set: { note: 'theirs' } });
    const edited = edit(original, (document) =>
      setField(document, 'note', { type: 'string', value: 'mine' }),
    );
    await expect(writes.updateDocument(request(original, edited))).resolves.toEqual({
      outcome: 'conflict',
    });
  });

  it('says when the document was deleted meanwhile', async () => {
    await docs().insertOne({ _id: 1, a: 1 });
    const { writes, browse } = services(client);
    const original = await read(browse, '1');
    await docs().deleteOne({ _id: 1 } as Document);
    const edited = literalText(parseCanonical(original)).replace('a: 1', 'a: 2');
    await expect(writes.updateDocument(request(original, edited))).resolves.toEqual({
      outcome: 'gone',
    });
    expect(await docs().countDocuments()).toBe(0);
  });

  it('sends nothing when nothing changed', async () => {
    await docs().insertOne({ _id: 1, a: 1.5 });
    const { writes, browse } = services(client);
    const original = await read(browse, '1');
    sent.length = 0;
    await expect(
      writes.updateDocument(request(original, literalText(parseCanonical(original)))),
    ).resolves.toEqual({ outcome: 'unchanged' });
    expect(sent).toEqual([]);
  });

  it('edits fields whose names dotted paths cannot reach', async () => {
    await docs().insertOne({ _id: 1, 'a.b': 1, $price: 2, nested: { 'x.y': 1, z: 1 } });
    const { writes, browse } = services(client);
    const original = await read(browse, '1');
    const edited = edit(original, (document) => {
      setField(document, 'a.b', { type: 'int32', value: '10' });
      setField(document, '$price', { type: 'int32', value: '20' });
      const nested = document.fields.find(([key]) => key === 'nested')?.[1];
      if (nested?.type === 'document') nested.fields[1] = ['z', { type: 'int32', value: '2' }];
      setField(document, 'new.field', {
        type: 'document',
        fields: [['$odd', { type: 'int32', value: '1' }]],
      });
    });
    await expect(writes.updateDocument(request(original, edited))).resolves.toMatchObject({
      outcome: 'saved',
    });
    const after = await docs().findOne({ _id: 1 } as Document);
    expect(after).toEqual({
      _id: 1,
      'a.b': 10,
      $price: 20,
      nested: { 'x.y': 1, z: 2 },
      'new.field': { $odd: 1 },
    });
  });

  it('refuses to compare a value whose field order it cannot know, but edits inside it', async () => {
    // A Map keeps the stored order: w first, then "2".
    await docs().insertOne({
      _id: 1,
      sizes: new Map<string, number>([
        ['w', 3],
        ['2', 1],
      ]),
      other: 1,
    });
    const { writes, browse } = services(client);
    const original = await read(browse, '1');
    // Replacing the whole value would need comparing it exactly.
    const whole = edit(original, (document) =>
      setField(document, 'sizes', { type: 'string', value: 'none' }),
    );
    await expect(writes.updateDocument(request(original, whole))).rejects.toMatchObject({
      code: 'WRITE_REFUSED',
      message: expect.stringContaining('look like numbers') as string,
    });
    // A field inside it can be compared on its own; the stored order is kept.
    const inside = literalText(parseCanonical(original)).replace('w: 3', 'w: 4');
    await expect(writes.updateDocument(request(original, inside))).resolves.toMatchObject({
      outcome: 'saved',
    });
    const raw = await docs().findOne({ _id: 1 } as Document, { raw: true });
    const sizes = BSON.deserialize(raw as unknown as Uint8Array)['sizes'] as Document;
    expect(sizes).toEqual({ '2': 1, w: 4 });
    // The stored order (w first) survives: check the raw bytes.
    const bytes = Buffer.from(raw as unknown as Uint8Array).toString('latin1');
    expect(bytes.indexOf('w\u0000')).toBeLessThan(bytes.indexOf('2\u0000'));
  });

  it('explains what the server refuses', async () => {
    await client.db('edit').command({
      collMod: 'docs',
      validator: { $jsonSchema: { required: ['name'] } },
    });
    try {
      await docs().insertOne({ _id: 1, name: 'Ada' });
      const { writes, browse } = services(client);
      const original = await read(browse, '1');
      const edited = literalText(parseCanonical(original)).replace(/,\n {2}name: "Ada"/, '');
      await expect(writes.updateDocument(request(original, edited))).rejects.toMatchObject({
        code: 'WRITE_REFUSED',
        message: expect.stringContaining('validation rules') as string,
      });
    } finally {
      await client.db('edit').command({ collMod: 'docs', validator: {} });
    }
  });

  it('reports a text that does not parse by position only', async () => {
    await docs().insertOne({ _id: 1, secret: 'ada@example.com' });
    const { writes, browse } = services(client);
    const original = await read(browse, '1');
    const error = (await writes
      .updateDocument(request(original, '{ _id: 1, secret: "ada@example.com" oops }'))
      .catch((caught: unknown) => caught)) as Error;
    expect(error).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(error.message).toBe('The document is not valid (line 1, column 37).');
  });

  it('sends no write for a read-only connection', async () => {
    await docs().insertOne({ _id: 1, a: 1 });
    const { writes, browse } = services(client, true);
    const original = await read(browse, '1');
    sent.length = 0;
    const edited = literalText(parseCanonical(original)).replace('a: 1', 'a: 2');
    await expect(writes.updateDocument(request(original, edited))).rejects.toMatchObject({
      code: 'READ_ONLY',
    });
    expect(sent.filter((name) => WRITE_COMMANDS.has(name))).toEqual([]);
    expect(await docs().findOne({ _id: 1 } as Document)).toEqual({ _id: 1, a: 1 });
  });
});

describe('changing _id', () => {
  it('must be confirmed', async () => {
    await docs().insertOne({ _id: 1, a: 1 });
    const { writes, browse } = services(client);
    const original = await read(browse, '1');
    const edited = literalText(parseCanonical(original)).replace('_id: 1', '_id: 2');
    await expect(writes.updateDocument(request(original, edited))).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    expect(await docs().countDocuments({ _id: 1 } as Document)).toBe(1);
  });

  it('copies and deletes on a standalone server', async () => {
    await docs().insertOne({ _id: 1, a: 1 });
    const { writes, browse } = services(client);
    const original = await read(browse, '1');
    const edited = literalText(parseCanonical(original)).replace('_id: 1', '_id: "new"');
    await expect(
      writes.updateDocument(request(original, edited, { confirmIdChange: true })),
    ).resolves.toMatchObject({ outcome: 'saved' });
    expect(await docs().find().toArray()).toEqual([{ _id: 'new', a: 1 }]);
  });

  it('removes the copy again when the old document changed meanwhile', async () => {
    await docs().insertOne({ _id: 1, a: 1 });
    const { writes, browse } = services(client);
    const original = await read(browse, '1');
    await docs().updateOne({ _id: 1 } as Document, { $set: { b: 2 } });
    const edited = literalText(parseCanonical(original)).replace('_id: 1', '_id: 2');
    await expect(
      writes.updateDocument(request(original, edited, { confirmIdChange: true })),
    ).resolves.toEqual({ outcome: 'conflict' });
    expect(await docs().find().toArray()).toEqual([{ _id: 1, a: 1, b: 2 }]);
  });

  it('refuses an _id that is taken', async () => {
    await docs().insertMany([{ _id: 1, a: 1 }, { _id: 2 }]);
    const { writes, browse } = services(client);
    const original = await read(browse, '1');
    const edited = literalText(parseCanonical(original)).replace('_id: 1', '_id: 2');
    await expect(
      writes.updateDocument(request(original, edited, { confirmIdChange: true })),
    ).rejects.toMatchObject({ code: 'WRITE_REFUSED' });
    expect(await docs().countDocuments()).toBe(2);
  });

  it('runs in one transaction on a replica set', async () => {
    await docs(replClient).insertOne({ _id: 1, a: 1 });
    const { writes, browse } = services(replClient);
    const original = await read(browse, '1');
    const edited = literalText(parseCanonical(original)).replace('_id: 1', '_id: 2');
    await expect(
      writes.updateDocument(request(original, edited, { confirmIdChange: true })),
    ).resolves.toMatchObject({ outcome: 'saved' });
    expect(await docs(replClient).find().toArray()).toEqual([{ _id: 2, a: 1 }]);

    // A conflict aborts the transaction: no copy is ever visible.
    const again = await read(browse, '2');
    await docs(replClient).updateOne({ _id: 2 } as Document, { $set: { a: 5 } });
    const moved = literalText(parseCanonical(again)).replace('_id: 2', '_id: 3');
    await expect(
      writes.updateDocument(request(again, moved, { confirmIdChange: true })),
    ).resolves.toEqual({ outcome: 'conflict' });
    expect(await docs(replClient).find().toArray()).toEqual([{ _id: 2, a: 5 }]);
  });
});
