// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { BSON, MongoClient, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  defaultConnectionForm,
  type ConnectionProfile,
  type CountDocumentsRequest,
  type FindDocumentsRequest,
  type Sort,
} from '@burrowly/shared';
import { ConnectionService } from '../connections/connection-service';
import { makeLogger } from '../connections/test-helpers';
import type { Logger } from '../logger';
import { startMongod } from '../test-mongod';
import { BrowseService } from './browse-service';

/*
 * Queries from the query bar against a real mongod: filters and projections,
 * counts within skip and limit, invalid queries, time limits, cancellation,
 * deep pages of 100,000 documents, and that nothing but reads reach the
 * server. `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000001';
const MANY = 100_000;
/** A value that must never appear in a log line. */
const SECRET = 'ada.lovelace@example.com';
/** A filter that takes about 1 ms per document, to make reads slow on purpose. */
const SLOW =
  '{ $expr: { $function: { body: "function () { sleep(1); return true; }", args: [], lang: "js" } } }';

let server: MongoMemoryServer;
let seed: MongoClient;
let connections: ConnectionService;

beforeAll(async () => {
  server = await startMongod();
  seed = new MongoClient(server.getUri());
  const db = seed.db('query');
  const many = db.collection('many');
  for (let start = 0; start < MANY; start += 10_000) {
    await many.insertMany(
      Array.from({ length: 10_000 }, (_, i) => {
        const n = start + i;
        return { n, group: n % 7, name: `user${n}`, tags: n % 2 ? ['odd'] : ['even', 'x'] };
      }),
      { ordered: false },
    );
  }
  await db.createCollection('sevens', { viewOn: 'many', pipeline: [{ $match: { group: 0 } }] });

  const port = Number(new URL(server.getUri()).port);
  const profile: ConnectionProfile = {
    id: CONNECTION_ID,
    name: 'Test',
    folder: '',
    color: 'none',
    readOnly: true,
    rememberHistory: true,
    editorMode: 'form',
    connection: { ...defaultConnectionForm(), hosts: [{ host: '127.0.0.1', port }] },
    createdAt: '2026-10-31T00:00:00.000Z',
    updatedAt: '2026-10-31T00:00:00.000Z',
  };
  connections = new ConnectionService({
    store: {
      getWithSecrets: () => Promise.resolve({ profile, secrets: {} }),
      pinHostKey: () => Promise.resolve(),
    },
    logger: makeLogger(),
    onStateChanged: () => undefined,
    timeoutMs: 3_000,
  });
  await connections.connect({ id: CONNECTION_ID });
}, 180_000);

afterAll(async () => {
  await connections?.closeAll();
  await seed?.close();
  await server?.stop();
});

function browse(options: { maxTimeMs?: number; logger?: Logger } = {}) {
  return new BrowseService({ sessions: connections, logger: makeLogger(), ...options });
}

function page(filter: string, overrides: Partial<FindDocumentsRequest> = {}): FindDocumentsRequest {
  return {
    requestId: randomUUID(),
    connectionId: CONNECTION_ID,
    database: 'query',
    collection: 'many',
    sort: [],
    skip: 0,
    limit: 50,
    query: { filter, projection: '' },
    ...overrides,
  };
}

function counting(
  query: CountDocumentsRequest['query'],
  overrides: Partial<CountDocumentsRequest> = {},
): CountDocumentsRequest {
  return {
    requestId: randomUUID(),
    connectionId: CONNECTION_ID,
    database: 'query',
    collection: 'many',
    type: 'collection',
    query,
    ...overrides,
  };
}

const docs = (texts: string[]): Document[] =>
  texts.map((text) => BSON.EJSON.parse(text, { relaxed: true }) as Document);

describe('find with a query', () => {
  it('filters with shell syntax', async () => {
    const { documents, hasMore } = await browse().find(
      page('{ n: { $lt: NumberLong(10) }, tags: "odd" }', { sort: [['n', -1]] }),
    );
    expect(docs(documents).map((d) => d['n'] as number)).toEqual([9, 7, 5, 3, 1]);
    expect(hasMore).toBe(false);
  });

  it('projects fields, and still pages by _id when _id is left out', async () => {
    const service = browse();
    const query = { filter: '{ group: 3 }', projection: '{ _id: 0, n: 1 }' };
    const first = await service.find(page('', { query, limit: 3 }));
    expect(docs(first.documents)).toEqual([{ n: 3 }, { n: 10 }, { n: 17 }]);
    const second = await service.find(page('', { query, limit: 3, skip: 3 }));
    expect(docs(second.documents)).toEqual([{ n: 24 }, { n: 31 }, { n: 38 }]);
  });

  it('pages through a filtered result with tied sort keys, missing and repeating nothing', async () => {
    const service = browse();
    const sort: Sort = [['group', 1]];
    const query = {
      filter: '{ group: { $in: [2, 5] }, n: { $lt: 20000 } }',
      projection: '{ n: 1 }',
    };
    const seen = new Set<number>();
    let skip = 0;
    for (;;) {
      const result = await service.find(page('', { query, sort, skip, limit: 1_000 }));
      for (const d of docs(result.documents)) seen.add(d['n'] as number);
      skip += result.documents.length;
      if (!result.hasMore) break;
    }
    const expected = Array.from({ length: 20_000 }, (_, n) => n).filter(
      (n) => n % 7 === 2 || n % 7 === 5,
    );
    expect(skip).toBe(expected.length);
    expect([...seen].sort((a, b) => a - b)).toEqual(expected);
  });

  it('filters a view', async () => {
    const { documents } = await browse().find(
      page('{ n: { $gte: 99990 } }', { collection: 'sevens' }),
    );
    expect(docs(documents).map((d) => d['n'] as number)).toEqual([99995]);
  });

  it('browses the whole collection when the query is empty', async () => {
    const withEmpty = await browse().find(page('  // nothing  ', { limit: 3 }));
    const without = await browse().find({ ...page('', { limit: 3 }), query: undefined });
    expect(withEmpty.documents).toEqual(without.documents);
  });
});

describe('invalid queries', () => {
  it('refuses text that does not parse, with a position and no text', async () => {
    const logger = makeLogger();
    const pending = browse({ logger }).find(page(`{ email: "${SECRET}", age: 30 + 1 }`));
    await expect(pending).rejects.toMatchObject({
      code: 'INVALID_QUERY',
      message: 'The filter is not valid (line 1, column 46).',
    });
    expect(JSON.stringify(vi_calls(logger))).not.toContain(SECRET);
  });

  it.each([
    [
      'an unknown operator',
      `{ email: "${SECRET}", age: { $gtt: 30 } }`,
      '',
      'unknown operator: $gtt',
    ],
    ['an invalid regex', `{ email: /(${SECRET}/ }`, '', 'Regular expression is invalid'],
    [
      '$where code that does not parse',
      `{ $where: "this.email == '${SECRET}' &&" }`,
      '',
      'SyntaxError',
    ],
    [
      'a projection mixing inclusion and exclusion',
      `{ email: "${SECRET}" }`,
      '{ n: 1, name: 0 }',
      'Cannot do exclusion on field name in inclusion projection',
    ],
  ])(
    'reports %s with the server’s explanation, and logs none of it',
    async (_label, filter, projection, explanation) => {
      const logger = makeLogger();
      const pending = browse({ logger }).find(page('', { query: { filter, projection } }));
      await expect(pending).rejects.toMatchObject({
        code: 'INVALID_QUERY',
        message: expect.stringContaining(explanation) as unknown,
      });
      const logged = JSON.stringify(vi_calls(logger));
      expect(logged).not.toContain(SECRET);
      expect(logged).not.toContain(explanation);
    },
  );

  it('refuses an invalid count filter too', async () => {
    await expect(
      browse().count(counting({ filter: '{ n: { $gtt: 1 } }', skip: 0, limit: 0 })),
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' });
  });
});

describe('count with a query', () => {
  it('counts what the filter selects, exactly', async () => {
    const result = await browse().count(counting({ filter: '{ group: 0 }', skip: 0, limit: 0 }));
    expect(result).toEqual({ count: Math.ceil(MANY / 7), estimated: false });
  });

  it('bounds the count by skip and limit', async () => {
    const count = (filter: string, skip: number, limit: number) =>
      browse().count(counting({ filter, skip, limit }));
    expect(await count('{ group: 0 }', 10, 100)).toEqual({ count: 100, estimated: false });
    expect(await count('{ group: 0 }', 14_280, 100)).toEqual({ count: 6, estimated: false });
    // No filter: the metadata estimate, bounded the same way.
    expect(await count('', 99_990, 0)).toEqual({ count: 10, estimated: true });
    expect(await count('{}', 5, 20)).toEqual({ count: 20, estimated: true });
  });

  it('counts a filtered view', async () => {
    const result = await browse().count(
      counting(
        { filter: '{ n: { $lt: 70 } }', skip: 0, limit: 0 },
        {
          collection: 'sevens',
          type: 'view',
        },
      ),
    );
    expect(result).toEqual({ count: 10, estimated: false });
  });

  it('counts a view it was told is a collection', async () => {
    // A script may query a view the renderer has not seen listed yet.
    const result = await browse().count(
      counting({ filter: '', skip: 0, limit: 0 }, { collection: 'sevens', type: 'collection' }),
    );
    expect(result.count).toBe(Math.ceil(MANY / 7));
  });

  it('gives up on a slow count and leaves the total unknown', async () => {
    const started = Date.now();
    const result = await browse().count(counting({ filter: SLOW, skip: 0, limit: 0 }));
    expect(result).toEqual({ count: null, estimated: false });
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('leaves the total unknown for $where filters, which the server cannot count', async () => {
    const filter = '{ $or: [{ $where: "this.n < 3" }, { n: 99999 }] }';
    const { documents } = await browse().find(page(filter, { sort: [['n', 1]] }));
    expect(docs(documents).map((d) => d['n'] as number)).toEqual([0, 1, 2, 99999]);
    expect(await browse().count(counting({ filter, skip: 0, limit: 0 }))).toEqual({
      count: null,
      estimated: false,
    });
  });
});

describe('time limits and cancellation', () => {
  it('stops a query at the server-side time limit', async () => {
    const started = Date.now();
    await expect(
      browse({ maxTimeMs: 300 }).find(page('{ $where: "sleep(1) || true" }', { limit: 1_000 })),
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('cancels a running query, and the server stops it', async () => {
    const service = browse();
    const request = page('{ $where: "sleep(1) || true", name: { $ne: "burrowly-cancel-probe" } }', {
      limit: 1_000,
    });
    const pending = service.find(request);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(service.cancel(request.requestId)).toEqual({ cancelled: true });
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });

    // The operation must not keep running on the server.
    const running = async () =>
      (
        await seed
          .db('admin')
          .aggregate([
            { $currentOp: {} },
            { $match: { 'command.filter.name.$ne': 'burrowly-cancel-probe' } },
          ])
          .toArray()
      ).length;
    const deadline = Date.now() + 10_000;
    while ((await running()) > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(await running()).toBe(0);
  });

  it('cancels a running count', async () => {
    const service = browse();
    const request = counting({ filter: SLOW, skip: 0, limit: 0 });
    const pending = service.count(request);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(service.cancel(request.requestId)).toEqual({ cancelled: true });
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
  });
});

describe('deep pages', () => {
  it.each<[string, string, Sort]>([
    ['by _id', '', []],
    ['by _id with a filter', '{ group: { $gte: 0 } }', []],
    ['by an unindexed field', '', [['n', -1]]],
  ])('fetches the last page of 100,000 documents %s within 3 s', async (_label, filter, sort) => {
    const started = performance.now();
    const { documents, hasMore } = await browse().find(
      page(filter, { sort, skip: MANY - 50, limit: 50 }),
    );
    const elapsed = performance.now() - started;
    expect(documents).toHaveLength(50);
    expect(hasMore).toBe(false);
    expect(elapsed).toBeLessThan(3_000);
    console.info(`deep page ${_label}: ${Math.round(elapsed)} ms`);
  });
});

describe('read-only', () => {
  /** Commands a query may send: reads, plus what the driver sends on its own. */
  const READS = new Set(['find', 'getMore', 'killCursors', 'aggregate', 'count']);
  const DRIVER = new Set(['hello', 'isMaster', 'ismaster', 'ping', 'endSessions', 'buildInfo']);

  it('sends nothing but reads to the server', async () => {
    const monitored = new MongoClient(server.getUri(), { monitorCommands: true });
    const sent: string[] = [];
    monitored.on('commandStarted', (event) => sent.push(event.commandName));
    await monitored.connect();
    try {
      const service = new BrowseService({
        sessions: { client: () => monitored },
        logger: makeLogger(),
      });
      const queries = [
        { filter: '{ group: 1, name: /^user1/ }', projection: '{ n: 1 }' },
        { filter: '{ $where: "this.n < 3" }', projection: '' },
        {
          filter: '{ $expr: { $lt: ["$n", 3] } }',
          projection: '{ doubled: { $multiply: ["$n", 2] } }',
        },
      ];
      for (const query of queries) {
        await service.find(page('', { query, sort: [['n', 1]], limit: 5 }));
        await service.count(counting({ filter: query.filter, skip: 1, limit: 10 }));
      }
      await service.count(counting({ filter: '', skip: 0, limit: 0 }));
      await service.count(
        counting({ filter: '{ n: 1 }', skip: 0, limit: 0 }, { collection: 'sevens', type: 'view' }),
      );
      await service.find(page('', { limit: 1_000 })); // reads in several batches
      await expect(service.find(page('{ $gtt: 1 }'))).rejects.toMatchObject({
        code: 'INVALID_QUERY',
      });
    } finally {
      await monitored.close();
    }
    const unexpected = sent.filter((name) => !READS.has(name) && !DRIVER.has(name));
    expect(unexpected).toEqual([]);
    expect(sent).toEqual(expect.arrayContaining(['find', 'aggregate', 'count']));
  });
});

/** Every argument the logger was called with. */
function vi_calls(logger: Logger): unknown[] {
  return Object.values(logger).flatMap(
    (method) => (method as unknown as { mock: { calls: unknown[][] } }).mock.calls,
  );
}
