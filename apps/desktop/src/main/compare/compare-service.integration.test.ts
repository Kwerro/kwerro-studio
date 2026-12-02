// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import {
  Binary,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  MongoClient,
  ObjectId,
  Timestamp,
} from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  compareDocuments,
  decodeBsonDocument,
  fieldOf,
  toExtendedJsonText,
  type BsonDocument,
} from '@kwerro/core';
import type {
  CompareSide,
  CompareStartRequest,
  CompareStatus,
  CompareSummary,
} from '@kwerro/shared';
import { makeLogger } from '../connections/test-helpers';
import { startMongod } from '../test-mongod';
import { JobRunner } from '../transfer/job-runner';
import { forkTestDataHost } from '../transfer/test-data-host';
import { CompareService } from './compare-service';

/*
 * Compare against real servers: a brute-force check over mixed _id types
 * (which also proves Kwerro's BSON order matches the server's), query and
 * pipeline sides, refusals, two connections, cancelling with the cursors
 * gone from the server, a collation that is not simple, documents read
 * again, 100,000 documents a side within a heap budget, and that only
 * reads reach the server. `pnpm test:integration`.
 */

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
/** Test documents with an _id of any type. */
type Loose = { _id: unknown; [key: string]: unknown };

const SECRET = 'ada.lovelace@example.com';
const LARGE = 100_000;

let serverA: MongoMemoryServer;
let serverB: MongoMemoryServer;
let clientA: MongoClient;
let clientB: MongoClient;
const sent: string[] = [];

beforeAll(async () => {
  [serverA, serverB] = await Promise.all([startMongod(), startMongod()]);
  clientA = new MongoClient(serverA.getUri(), { monitorCommands: true });
  clientA.on('commandStarted', (event) => sent.push(event.commandName));
  clientB = new MongoClient(serverB.getUri());
  await Promise.all([clientA.connect(), clientB.connect()]);
}, 180_000);

afterAll(async () => {
  await Promise.all([clientA?.close(), clientB?.close()]);
  await Promise.all([serverA?.stop(), serverB?.stop()]);
});

function makeService(
  saveFile: (name: string) => Promise<string | null> = () => Promise.resolve(null),
) {
  const logger = makeLogger();
  const jobs = new JobRunner({ logger, send: () => undefined });
  const finished = new Map<string, (summary: CompareSummary) => void>();
  const progress: CompareSummary[] = [];
  const service = new CompareService({
    sessions: { client: (id) => (id === A ? clientA : id === B ? clientB : undefined) },
    jobs,
    logger,
    fork: forkTestDataHost,
    saveFile,
    send: (summary) => {
      progress.push(summary);
      if (summary.state !== 'running') finished.get(summary.compareId)?.(summary);
    },
  });
  /** Starts a compare and resolves its last summary. */
  const compare = (
    left: CompareSide,
    right: CompareSide,
    options = { keyOrder: false, numberTypes: true },
  ) => {
    const compareId = randomUUID();
    const done = new Promise<CompareSummary>((resolve) => finished.set(compareId, resolve));
    const request: CompareStartRequest = { compareId, left, right, options };
    const { jobId } = service.start(request);
    return { compareId, jobId, done };
  };
  return { service, jobs, logger, compare, progress };
}

const side = (collection: string, extra: Partial<CompareSide> = {}, connectionId = A) => ({
  connectionId,
  database: 'cmp',
  collection,
  ...extra,
});

/** Ids of many BSON types, none equal to another by value. */
const IDS: unknown[] = [
  new MinKey(),
  null,
  new Int32(-5),
  Long.fromString('9007199254740993'),
  new Double(2.5),
  Decimal128.fromString('3.25'),
  new Double(Number.NaN),
  '',
  'apple',
  'Banana',
  '\u{1F600}',
  '～',
  { a: 1 },
  { a: 1, b: 2 },
  { b: 0 },
  new Binary(Buffer.from([1, 2, 3]), 0),
  new Binary(Buffer.alloc(16, 9), 4),
  new ObjectId('000000000000000000000001'),
  new ObjectId('ffffffffffffffffffffffff'),
  false,
  true,
  new Date(-1),
  new Date(0),
  new Timestamp({ t: 1, i: 2 }),
  new MaxKey(),
];

async function bruteForce(left: string, right: string) {
  const read = async (name: string) => {
    const docs = await clientA.db('cmp').collection<Loose>(name).find({}, { raw: true }).toArray();
    const map = new Map<string, BsonDocument>();
    for (const raw of docs as unknown as Uint8Array[]) {
      const document = decodeBsonDocument(new Uint8Array(raw));
      map.set(toExtendedJsonText(fieldOf(document, '_id')!, 'canonical'), document);
    }
    return map;
  };
  const [l, r] = await Promise.all([read(left), read(right)]);
  const expected = new Map<string, CompareStatus>();
  for (const [id, document] of l) {
    const other = r.get(id);
    if (!other) expected.set(id, 'removed');
    else if (compareDocuments(document, other).changes.length > 0) expected.set(id, 'changed');
  }
  for (const id of r.keys()) if (!l.has(id)) expected.set(id, 'added');
  return expected;
}

describe('CompareService', () => {
  it('matches a brute-force diff over every kind of _id, in the server’s order', async () => {
    const db = clientA.db('cmp');
    const left = IDS.map((_id, i) => ({ _id, n: new Int32(i), email: SECRET }));
    const right = IDS.map((_id, i) => ({ _id, n: new Int32(i), email: SECRET }))
      .filter((_, i) => i % 7 !== 3)
      .map((doc, i) => (i % 5 === 1 ? { ...doc, n: new Double(i) } : doc));
    right.push({ _id: 'only-right', n: new Int32(0), email: SECRET });
    // The same fields in another order: the same by default.
    right.push({ email: SECRET, n: new Int32(99), _id: 'reordered' });
    left.push({ _id: 'reordered', n: new Int32(99), email: SECRET });
    await db.collection<Loose>('mixedL').insertMany(left);
    await db.collection<Loose>('mixedR').insertMany(right);

    const { service, compare, logger } = makeService();
    const { compareId, done } = compare(side('mixedL'), side('mixedR'));
    const summary = await done;
    expect(summary.error).toBeNull();
    expect(summary.state).toBe('succeeded');
    const { entries } = service.result({ compareId, offset: 0, limit: 500 });
    const expected = await bruteForce('mixedL', 'mixedR');
    expect(new Map(entries.map((entry) => [entry.id, entry.status]))).toEqual(expected);
    expect(summary.counts.left).toBe(left.length);
    expect(summary.counts.right).toBe(right.length);
    expect(summary.counts.same + summary.counts.changed + summary.counts.removed).toBe(left.length);
    // Never a value, an id or a name in the logs.
    const logged = JSON.stringify(
      [logger.debug, logger.info, logger.warn, logger.error].map((fn) => vi.mocked(fn).mock.calls),
    );
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain('apple');
    expect(logged).not.toContain('mixedL');

    // Key order counts when asked.
    const strict = compare(side('mixedL'), side('mixedR'), { keyOrder: true, numberTypes: true });
    const strictSummary = await strict.done;
    expect(strictSummary.counts.changed).toBe(summary.counts.changed + 1);
  });

  it('compares query results and read-only pipelines, and refuses one that writes', async () => {
    const db = clientA.db('cmp');
    await db
      .collection<Loose>('people')
      .insertMany(Array.from({ length: 50 }, (_, i) => ({ _id: i, age: i, group: i % 3 })));
    const { service, compare } = makeService();
    const query = (filter: string) => ({ filter, projection: '', sort: '', skip: 0, limit: 0 });
    const run = compare(
      side('people', { query: query('{ age: { $lt: 30 } }') }),
      side('people', { query: query('{ age: { $gte: 10, $lt: 40 } }') }),
    );
    const summary = await run.done;
    expect(summary.counts).toMatchObject({ removed: 10, added: 10, same: 20, changed: 0 });

    // Sort, skip and limit pick the documents; the compare still matches by _id.
    const limited = compare(
      side('people', { query: { ...query(''), sort: '{ age: -1 }', limit: 5 } }),
      side('people', { pipeline: '[ { $match: { age: { $gte: 45 } } } ]' }),
    );
    expect((await limited.done).counts).toMatchObject({ same: 5, added: 0, removed: 0 });

    expect(() =>
      service.start({
        compareId: randomUUID(),
        left: side('people', { pipeline: '[ { $out: "copy" } ]' }),
        right: side('people'),
        options: { keyOrder: false, numberTypes: true },
      }),
    ).toThrow(/writes/);
    expect(await db.listCollections({ name: 'copy' }).toArray()).toEqual([]);
    expect(() =>
      service.start({
        compareId: randomUUID(),
        left: side('people', { query: query('{ age: ') }),
        right: side('people'),
        options: { keyOrder: false, numberTypes: true },
      }),
    ).toThrow(/line 1/);
  });

  it('stops on a document without _id and on the same _id twice', async () => {
    const { compare } = makeService();
    const noId = compare(
      side('people', {
        query: { filter: '', projection: '{ _id: 0 }', sort: '', skip: 0, limit: 0 },
      }),
      side('people'),
    );
    expect((await noId.done).error?.code).toBe('NO_ID');
    const twice = compare(
      side('people', { pipeline: '[ { $project: { _id: "$group" } } ]' }),
      side('people'),
    );
    expect((await twice.done).error?.code).toBe('DUPLICATE_ID');
  });

  it('compares across two connections, and reads documents again with what changed since', async () => {
    await clientA
      .db('cmp')
      .collection<Loose>('shared')
      .insertMany([
        { _id: 1, v: 'a' },
        { _id: 2, v: 'b' },
      ]);
    await clientB
      .db('cmp')
      .collection<Loose>('shared')
      .insertMany([
        { _id: 1, v: 'a' },
        { _id: 2, v: 'B' },
      ]);
    const { service, compare } = makeService();
    const run = compare(side('shared'), side('shared', {}, B));
    expect((await run.done).counts).toMatchObject({ same: 1, changed: 1 });
    const [entry] = service.result({ compareId: run.compareId, offset: 0, limit: 10 }).entries;
    expect(entry).toMatchObject({
      status: 'changed',
      changes: [{ path: ['v'], change: 'changed' }],
    });
    const first = await service.documents(run.compareId, entry!.id);
    expect(first).toMatchObject({ changedSince: false });
    expect(first.left).toContain('"b"');
    expect(first.right).toContain('"B"');
    await clientB
      .db('cmp')
      .collection<{ _id: number; v: string }>('shared')
      .updateOne({ _id: 2 }, { $set: { v: 'b' } });
    expect(await service.documents(run.compareId, entry!.id)).toMatchObject({
      changedSince: true,
      changes: [],
    });
  });

  it('sorts _id by the simple collation even when the collection’s default is not', async () => {
    const db = clientA.db('cmp');
    await db.createCollection('collated', { collation: { locale: 'en', strength: 2 } });
    await db.collection<Loose>('collated').insertMany(['a', 'B', 'c', 'D'].map((_id) => ({ _id })));
    await db.collection<Loose>('plain').insertMany(['a', 'B', 'c'].map((_id) => ({ _id })));
    const { compare } = makeService();
    const summary = await compare(side('collated'), side('plain')).done;
    expect(summary.error).toBeNull();
    expect(summary.counts).toMatchObject({ same: 3, removed: 1 });
  });

  it(`compares ${LARGE.toLocaleString('en')} documents a side within a heap budget, only reading`, async () => {
    const db = clientA.db('cmp');
    for (const name of ['bigL', 'bigR']) {
      for (let start = 0; start < LARGE; start += 10_000) {
        await db.collection<Loose>(name).insertMany(
          Array.from({ length: 10_000 }, (_, i) => ({
            _id: start + i,
            name: `person ${start + i}`,
            tags: ['a', 'b'],
            n: name === 'bigR' && (start + i) % 1000 === 0 ? -1 : start + i,
          })),
        );
      }
    }
    const { compare } = makeService();
    sent.length = 0;
    // Measure what the compare keeps alive, not garbage V8 has yet to collect:
    // a full collection before each sample (tests do not run with --expose-gc).
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    gc();
    const before = process.memoryUsage().heapUsed;
    let peak = before;
    const timer = setInterval(() => {
      gc();
      peak = Math.max(peak, process.memoryUsage().heapUsed);
    }, 50);
    const started = performance.now();
    const summary = await compare(side('bigL'), side('bigR')).done;
    const seconds = (performance.now() - started) / 1000;
    clearInterval(timer);
    expect(summary.counts).toMatchObject({ left: LARGE, right: LARGE, changed: LARGE / 1000 });
    expect(summary.counts.same).toBe(LARGE - LARGE / 1000);
    expect((peak - before) / 1024 / 1024).toBeLessThan(96);
    process.stdout.write(
      `compare ${LARGE}x2: ${seconds.toFixed(2)} s, heap +${((peak - before) / 1024 / 1024).toFixed(0)} MB\n`,
    );
    const reads = new Set(['aggregate', 'getMore', 'killCursors', 'endSessions', 'hello', 'ping']);
    expect(sent.filter((name) => !reads.has(name))).toEqual([]);
  }, 180_000);

  it('cancels through the job, leaving no cursor open on the server', async () => {
    const { compare, jobs } = makeService();
    const openCursors = async () => {
      const status = await clientA.db('admin').command({ serverStatus: 1 });
      const metrics = status['metrics'] as { cursor: { open: { total: number } } };
      return Number(metrics.cursor.open.total);
    };
    const baseline = await openCursors();
    const run = compare(side('bigL'), side('bigR'));
    await vi.waitFor(() =>
      expect(jobs.list().find((job) => job.jobId === run.jobId)?.documents).toBeGreaterThan(0),
    );
    expect(jobs.cancel(run.jobId)).toEqual({ cancelled: true });
    const summary = await run.done;
    expect(summary.state).toBe('cancelled');
    await vi.waitFor(async () => expect(await openCursors()).toBe(baseline), { timeout: 10_000 });
  }, 60_000);

  it('exports every difference with both documents, and leaves no file when stopped', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kwerro-compare-'));
    try {
      const file = join(dir, 'differences.json');
      const { service, compare, jobs, progress } = makeService(() => Promise.resolve(file));
      const run = compare(side('mixedL'), side('mixedR'));
      const summary = await run.done;
      const sent = progress.length;
      const { jobId } = await service.export(run.compareId);
      expect(jobId).not.toBeNull();
      await vi.waitFor(() =>
        expect(jobs.list().find((job) => job.jobId === jobId)?.state).toBe('succeeded'),
      );
      // The export's progress is its job's: the compare's own summary does not change.
      expect(progress.length).toBe(sent);
      const text = await readFile(file, 'utf8');
      const records = JSON.parse(text) as { status: string; left?: unknown; right?: unknown }[];
      const { added, removed, changed } = summary.counts;
      expect(records).toHaveLength(added + removed + changed);
      expect(
        records.filter((record) => record.status === 'changed').every((r) => r.left && r.right),
      ).toBe(true);
      expect(
        records.filter((record) => record.status === 'removed').every((r) => r.left && !r.right),
      ).toBe(true);
      expect(text).toContain('"$numberInt"');
      if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);

      // Stopped midway: no file, partial or not.
      const big = join(dir, 'big.json');
      const second = makeService(() => Promise.resolve(big));
      const bigRun = second.compare(side('bigL'), side('bigR'));
      await bigRun.done;
      const started = await second.service.export(bigRun.compareId);
      await vi.waitFor(() =>
        expect(
          second.jobs.list().find((job) => job.jobId === started.jobId)?.documents,
        ).toBeGreaterThan(0),
      );
      second.jobs.cancel(started.jobId!);
      await vi.waitFor(() =>
        expect(second.jobs.list().find((job) => job.jobId === started.jobId)?.state).toBe(
          'cancelled',
        ),
      );
      expect((await readdir(dir)).filter((name) => name.startsWith('big'))).toEqual([]);

      // Cancelling the Save dialog starts nothing.
      const none = makeService();
      const quick = none.compare(side('shared'), side('shared', {}, B));
      await quick.done;
      await expect(none.service.export(quick.compareId)).resolves.toEqual({ jobId: null });
      expect(none.jobs.list()).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
