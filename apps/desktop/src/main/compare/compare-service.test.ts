// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, Long, type AggregationCursor } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import { SideReader, sideStages } from './compare-service';

const A = '00000000-0000-4000-8000-00000000000a';

/** A cursor stand-in that returns these documents as raw BSON. */
function fakeCursor(documents: object[]) {
  const queue = documents.map((document) => BSON.serialize(document));
  return {
    id: Long.fromNumber(42),
    namespace: { db: 'db', collection: 'coll' },
    next: vi.fn(() => Promise.resolve(queue.shift() ?? null)),
    close: vi.fn(() => Promise.resolve()),
  } as unknown as AggregationCursor;
}

const client = (command = vi.fn(() => Promise.resolve({}))) =>
  ({ db: () => ({ command }) }) as never;

async function readAll(documents: object[]) {
  const reader = new SideReader(fakeCursor(documents), 'left', client());
  const ids: unknown[] = [];
  for (let read = await reader.next(); read; read = await reader.next()) ids.push(read.id);
  return ids;
}

describe('SideReader', () => {
  it('reads documents in _id order', async () => {
    await expect(readAll([{ _id: 1 }, { _id: 2.5 }, { _id: 'a' }])).resolves.toHaveLength(3);
  });

  it('stops on a document without _id, the same _id twice, or an _id out of order', async () => {
    await expect(readAll([{ _id: 1 }, { n: 2 }])).rejects.toMatchObject({ code: 'NO_ID' });
    await expect(readAll([{ _id: 1 }, { _id: 1.0 }])).rejects.toMatchObject({
      code: 'DUPLICATE_ID',
    });
    await expect(readAll([{ _id: 'b' }, { _id: 'a' }])).rejects.toMatchObject({
      code: 'OUT_OF_ORDER',
    });
    // Numbers before strings, whatever JavaScript would say.
    await expect(readAll([{ _id: 'a' }, { _id: 1 }])).rejects.toMatchObject({
      code: 'OUT_OF_ORDER',
    });
  });

  it('kills its cursor on the server unless it was read to the end', async () => {
    const command = vi.fn(() => Promise.resolve({}));
    const stopped = new SideReader(fakeCursor([{ _id: 1 }, { _id: 2 }]), 'left', client(command));
    await stopped.next();
    await stopped.close();
    expect(command).toHaveBeenCalledWith({ killCursors: 'coll', cursors: [Long.fromNumber(42)] });

    command.mockClear();
    const ended = new SideReader(fakeCursor([{ _id: 1 }]), 'left', client(command));
    while (await ended.next());
    await ended.close();
    expect(command).not.toHaveBeenCalled();
  });
});

describe('sideStages', () => {
  const side = { connectionId: A, database: 'db', collection: 'coll' };
  const query = { filter: '', projection: '', sort: '', skip: 0, limit: 0 };

  it('reads a whole collection, a query in its order, or a pipeline', () => {
    expect(sideStages(side)).toEqual([]);
    const plain = (stages: unknown) => JSON.parse(JSON.stringify(stages)) as unknown;
    expect(
      plain(
        sideStages({
          ...side,
          query: {
            filter: '{ a: 1 }',
            projection: '{ b: 1 }',
            sort: '{ c: -1 }',
            skip: 2,
            limit: 3,
          },
        }),
      ),
    ).toEqual([
      { $match: { a: 1 } },
      { $sort: { c: -1 } },
      { $skip: 2 },
      { $limit: 3 },
      { $project: { b: 1 } },
    ]);
    expect(sideStages({ ...side, query })).toEqual([]);
    const pipeline = '[ { $match: { a: 1 } }, // { $limit: 1 },\n ]';
    expect(plain(sideStages({ ...side, pipeline }))).toEqual([{ $match: { a: 1 } }]);
  });

  it('refuses a pipeline that writes, and a query that does not parse, by position', () => {
    expect(() => sideStages({ ...side, pipeline: '[ { $merge: { into: "x" } } ]' })).toThrow(
      /writes/,
    );
    expect(() => sideStages({ ...side, query: { ...query, filter: '{ a: ' } })).toThrow(
      /line 1, column/,
    );
  });
});
