// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import {
  Binary,
  BSON,
  BSONRegExp,
  Decimal128,
  Double,
  Int32,
  Long,
  MongoClient,
  ObjectId,
  type Document,
} from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  PIPELINE_PREVIEW_SIZE,
  type IpcParsedRequest,
  type PipelinePreviewRequest,
} from '@burrowly/shared';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import type { Logger } from '../logger';
import { startMongod } from '../test-mongod';
import { AggregateService } from './aggregate-service';

/*
 * Pipeline previews against a real mongod: every BSON type kept, the limit
 * on what a preview shows, reading only the first documents, the server's
 * refusals, time limits, cancellation, and that a pipeline that writes is
 * refused before anything reaches the server. `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000006';
const MANY = 20_000;
/** A value that must never appear in a log line. */
const SECRET = 'grace.hopper@example.com';
/** A stage that takes about 1 ms per document, to make previews slow on purpose. */
const SLOW =
  '{ $match: { $expr: { $function: { body: "function () { sleep(1); return true; }", args: [], lang: "js" } } } }';

let server: MongoMemoryServer;
let client: MongoClient;
const sent: { name: string; command: Document }[] = [];

beforeAll(async () => {
  server = await startMongod();
  client = new MongoClient(server.getUri(), { monitorCommands: true });
  client.on('commandStarted', (event) =>
    sent.push({ name: event.commandName, command: event.command }),
  );
  await client.connect();
  const db = client.db('agg');
  await db.collection('types').insertOne({
    _id: new ObjectId('0123456789abcdef01234567'),
    int: new Int32(5),
    long: Long.fromString('9007199254740993'),
    double: new Double(5),
    decimal: Decimal128.fromString('0.1'),
    date: new Date(Date.UTC(2026, 0, 2)),
    uuid: new Binary(Buffer.alloc(16, 7), 4),
    regex: new BSONRegExp('^a', 'imsx'),
    email: SECRET,
  });
  const many = db.collection('many');
  for (let start = 0; start < MANY; start += 10_000) {
    await many.insertMany(
      Array.from({ length: 10_000 }, (_, i) => ({ n: start + i, group: (start + i) % 5 })),
    );
  }
}, 180_000);

afterAll(async () => {
  await client?.close();
  await server?.stop();
});

function service(
  options: {
    logger?: Logger;
    previewMaxTimeMs?: number;
    previewBudget?: number;
    countMaxTimeMs?: number;
  } = {},
) {
  const logger = options.logger ?? makeLogger();
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  return { operations, aggregate: new AggregateService({ operations, logger, ...options }) };
}

function preview(
  pipeline: string,
  overrides: Partial<PipelinePreviewRequest> = {},
): IpcParsedRequest<'aggregate:preview'> {
  return {
    requestId: randomUUID(),
    connectionId: CONNECTION_ID,
    database: 'agg',
    collection: 'many',
    pipeline,
    sampleInput: false,
    ...overrides,
  };
}

function run(
  pipeline: string,
  overrides: Partial<IpcParsedRequest<'aggregate:run'>> = {},
): IpcParsedRequest<'aggregate:run'> {
  const { sampleInput: _, ...request } = preview(pipeline);
  return { ...request, skip: 0, limit: 50, ...overrides };
}

function count(pipeline: string): IpcParsedRequest<'aggregate:count'> {
  const { sampleInput: _, ...request } = preview(pipeline);
  return request;
}

const parsed = (documents: string[]): Document[] =>
  documents.map((text) => BSON.EJSON.parse(text, { relaxed: false }) as Document);

describe('pipeline previews', () => {
  it('keeps every BSON type, in canonical Extended JSON', async () => {
    const { documents } = await service().aggregate.preview(
      preview('[ { $project: { email: 0 } } ]', { collection: 'types' }),
    );
    const [document] = documents;
    expect(document).toBeDefined();
    const json = JSON.parse(document ?? '{}') as Record<string, unknown>;
    expect(json['int']).toEqual({ $numberInt: '5' });
    expect(json['long']).toEqual({ $numberLong: '9007199254740993' });
    expect(json['double']).toEqual({ $numberDouble: '5.0' });
    expect(json['decimal']).toEqual({ $numberDecimal: '0.1' });
    expect(json['uuid']).toEqual({
      $binary: { base64: 'BwcHBwcHBwcHBwcHBwcHBw==', subType: '04' },
    });
    expect(json['regex']).toEqual({ $regularExpression: { pattern: '^a', options: 'imsx' } });
  });

  it('reads values written in shell syntax exactly', async () => {
    const { documents } = await service().aggregate.preview(
      preview(
        '[ { $match: { long: NumberLong("9007199254740993") } }, { $project: { _id: 1 } } ]',
        {
          collection: 'types',
        },
      ),
    );
    expect(documents).toHaveLength(1);
  });

  it('shows at most a few documents, and says when more follow', async () => {
    const result = await service().aggregate.preview(preview('[ { $sort: { n: 1 } } ]'));
    expect(result.documents).toHaveLength(PIPELINE_PREVIEW_SIZE);
    expect(result.hasMore).toBe(true);
    expect(parsed(result.documents).map((d) => Number(d['n']))).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
    ]);
    const last = await service().aggregate.preview(preview('[ { $match: { n: { $lt: 3 } } } ]'));
    expect(last.documents).toHaveLength(3);
    expect(last.hasMore).toBe(false);
  });

  it('previews the empty pipeline and leaves out stages that are off', async () => {
    const all = await service().aggregate.preview(preview('[]'));
    expect(all.documents).toHaveLength(PIPELINE_PREVIEW_SIZE);
    const off = await service().aggregate.preview(
      preview('[ { $match: { n: 4 } },\n  // { $match: { n: 5 } },\n]'),
    );
    expect(parsed(off.documents).map((d) => Number(d['n']))).toEqual([4]);
  });

  it('reads only the first documents when asked to', async () => {
    const pipeline = '[ { $group: { _id: null, count: { $sum: 1 } } } ]';
    const whole = await service().aggregate.preview(preview(pipeline));
    const sample = await service().aggregate.preview(preview(pipeline, { sampleInput: true }));
    expect(Number(parsed(whole.documents)[0]?.['count'])).toBe(MANY);
    expect(Number(parsed(sample.documents)[0]?.['count'])).toBe(1_000);
  });

  it('stops early when documents are large, sending at least one', async () => {
    const result = await service({ previewBudget: 10 }).aggregate.preview(preview('[]'));
    expect(result.documents).toHaveLength(1);
    expect(result).toMatchObject({ hasMore: true, truncatedBySize: true });
  });

  it("shows the server's refusal of a stage", async () => {
    await expect(
      service().aggregate.preview(preview('[ { $matchh: { n: 1 } } ]')),
    ).rejects.toMatchObject({
      code: 'INVALID_QUERY',
      message: expect.stringContaining('$matchh') as string,
    });
    await expect(
      service().aggregate.preview(preview('[ { $group: { total: { $sum: 1 } } } ]')),
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' });
  });

  it('gives a position, never the text, for a pipeline that does not parse', async () => {
    await expect(
      service().aggregate.preview(preview(`[ { $match: { email: "${SECRET}" } `)),
    ).rejects.toMatchObject({
      code: 'INVALID_QUERY',
      message: expect.not.stringContaining(SECRET) as string,
    });
  });

  it('stops at the time limit', async () => {
    await expect(
      service({ previewMaxTimeMs: 200 }).aggregate.preview(
        preview(`[ ${SLOW}, { $group: { _id: null, n: { $sum: 1 } } } ]`),
      ),
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('is cancelled through the shared cancel registry', async () => {
    const { operations, aggregate } = service();
    const request = preview(`[ ${SLOW}, { $group: { _id: null, n: { $sum: 1 } } } ]`);
    const running = aggregate.preview(request);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(operations.cancel(request.requestId)).toEqual({ cancelled: true });
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('never logs the pipeline, values or server messages', async () => {
    const logger = makeLogger();
    const { aggregate } = service({ logger });
    await aggregate
      .preview(preview(`[ { $match: { email: "${SECRET}" } }, { $matchh: 1 } ]`))
      .catch(() => undefined);
    await aggregate.preview(
      preview(`[ { $match: { email: "${SECRET}" } } ]`, { collection: 'types' }),
    );
    const logged = JSON.stringify(
      [logger.debug, logger.info, logger.warn, logger.error].flatMap(
        (method) => vi.mocked(method).mock.calls,
      ),
    );
    expect(logged).toContain('pipeline_preview');
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain('$matchh');
  });
});

describe('whole runs', () => {
  const small = '[ { $match: { n: { $lt: 120 } } }, { $sort: { n: 1 } } ]';

  it('pages through the output with $skip and $limit after the pipeline', async () => {
    const { aggregate } = service();
    const second = await aggregate.run(run(small, { skip: 50, limit: 50 }));
    expect(parsed(second.documents).map((document) => Number(document.n))).toEqual(
      Array.from({ length: 50 }, (_, i) => 50 + i),
    );
    expect(second.hasMore).toBe(true);
    const last = await aggregate.run(run(small, { skip: 100, limit: 50 }));
    expect(last.documents).toHaveLength(20);
    expect(last.hasMore).toBe(false);
  });

  it('may use disk, within a time limit', async () => {
    const before = sent.length;
    await service().aggregate.run(run(small));
    const command = sent.slice(before).find((event) => event.name === 'aggregate')?.command;
    expect(command).toMatchObject({ allowDiskUse: true, maxTimeMS: 30_000 });
    // The pipeline's own two stages, then one past the page to learn whether more follow.
    const stages = command?.pipeline as Document[];
    expect(stages).toHaveLength(3);
    expect(stages[2]).toEqual({ $limit: 51 });
  });

  it('keeps every BSON type', async () => {
    const [document] = (await service().aggregate.run(run('[]', { collection: 'types' })))
      .documents;
    expect(document).toContain('"$numberLong":"9007199254740993"');
    expect(document).toContain('"$numberDecimal":"0.1"');
  });

  it('counts what the pipeline outputs', async () => {
    const { aggregate } = service();
    expect(await aggregate.count(count('[ { $match: { group: 1 } } ]'))).toEqual({
      count: MANY / 5,
    });
    expect(await aggregate.count(count('[ { $match: { n: -1 } } ]'))).toEqual({ count: 0 });
  });

  it('gives up counting at the time limit, leaving the count unknown', async () => {
    expect(await service({ countMaxTimeMs: 200 }).aggregate.count(count(`[ ${SLOW} ]`))).toEqual({
      count: null,
    });
  });

  it("shows the server's refusal of a stage", async () => {
    await expect(service().aggregate.run(run('[ { $matchh: {} } ]'))).rejects.toMatchObject({
      code: 'INVALID_QUERY',
    });
    await expect(service().aggregate.count(count('[ { $matchh: {} } ]'))).rejects.toMatchObject({
      code: 'INVALID_QUERY',
    });
  });

  it('never logs the pipeline or values', async () => {
    const logger = makeLogger();
    const { aggregate } = service({ logger });
    const pipeline = `[ { $match: { email: "${SECRET}" } } ]`;
    await aggregate.run(run(pipeline, { collection: 'types' }));
    await aggregate.count({ ...count(pipeline), collection: 'types' });
    const logged = JSON.stringify(
      [logger.debug, logger.info, logger.warn, logger.error].flatMap(
        (method) => vi.mocked(method).mock.calls,
      ),
    );
    expect(logged).toContain('aggregate.ran');
    expect(logged).not.toContain(SECRET);
  });
});

describe('pipelines that write', () => {
  const writing = [
    '[ { $out: "copy" } ]',
    '[ { $match: {} }, { $merge: { into: "copy" } } ]',
    '[ { $out: { db: "other", coll: "copy" } } ]',
    '[ { $facet: { a: [ { $out: "copy" } ] } } ]',
    '[ { $lookup: { from: "many", pipeline: [ { $merge: "copy" } ], as: "x" } } ]',
    '[ { $changeStream: {} } ]',
  ];

  it('are refused before anything reaches the server', async () => {
    const before = sent.length;
    const { aggregate } = service();
    for (const pipeline of writing) {
      for (const sending of [
        aggregate.preview(preview(pipeline)),
        aggregate.run(run(pipeline)),
        aggregate.count(count(pipeline)),
      ]) {
        await expect(sending).rejects.toMatchObject({ code: 'INVALID_QUERY' });
      }
    }
    expect(sent.slice(before)).toEqual([]);
    const names = await client.db('agg').listCollections({}, { nameOnly: true }).toArray();
    expect(names.map((c) => c.name)).not.toContain('copy');
    const other = await client.db('other').listCollections({}, { nameOnly: true }).toArray();
    expect(other).toEqual([]);
  });

  it('may still be previewed up to the stage that writes', async () => {
    const result = await service().aggregate.preview(
      preview('[ { $match: { n: 1 } },\n  // { $out: "copy" },\n]'),
    );
    expect(result.documents).toHaveLength(1);
  });
});
