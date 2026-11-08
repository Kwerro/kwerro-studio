// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { MongoClient, type Document } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ReadOperations } from '../browse/read-operations';
import { makeLogger } from '../connections/test-helpers';
import { startMongod } from '../test-mongod';
import { SchemaAnalysisService } from './schema-analysis';

/*
 * Schema analysis against a real mongod: the size asked for, a filter, a
 * collection smaller than the sample, types kept, a bad filter refused, and
 * no values in the logs. `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-00000000000c';
const SECRET = 'schema-value-marker';

let server: MongoMemoryServer;
let client: MongoClient;

beforeAll(async () => {
  server = await startMongod();
  client = new MongoClient(server.getUri());
  await client.connect();
  await client
    .db('sa')
    .collection<{ _id: number } & Document>('people')
    .insertMany(
      Array.from({ length: 2_000 }, (_, i) => ({
        _id: i,
        kind: i % 2 === 0 ? 'even' : 'odd',
        email: `${i}-${SECRET}`,
        age: 20 + (i % 50),
        tags: ['a'],
      })),
    );
}, 180_000);

afterAll(async () => {
  await client?.close();
  await server?.stop();
});

function service() {
  const logger = makeLogger();
  const operations = new ReadOperations({ sessions: { client: () => client }, logger });
  return { analysis: new SchemaAnalysisService({ operations, logger }), logger };
}

const analyze = (analysis: SchemaAnalysisService, size: 100 | 1_000 | 10_000, filter?: string) =>
  analysis.analyze({
    requestId: randomUUID(),
    connectionId: CONNECTION_ID,
    database: 'sa',
    collection: 'people',
    size,
    ...(filter !== undefined && { filter }),
  });

describe('schema analysis', () => {
  it('samples the size asked for, and describes each path and its values', async () => {
    const { analysis } = service();
    const result = await analyze(analysis, 1_000);
    expect(result.sampled + result.duplicates).toBe(1_000);
    expect(result.stoppedBy).toBeUndefined();
    const age = result.fields.find((field) => field.path === 'age');
    expect(age?.types).toEqual([{ type: 'int', count: result.sampled }]);
    expect(age?.numbers).toMatchObject({ min: expect.any(Number) as unknown });
    expect(age?.numbers?.min).toBeGreaterThanOrEqual(20);
    expect(age?.numbers?.max).toBeLessThanOrEqual(69);
    const kind = result.fields.find((field) => field.path === 'kind');
    expect(kind?.distinct).toEqual({ count: 2, more: false });
    expect(result.fields.find((field) => field.path === 'tags[]')?.top?.[0]?.value).toBe('"a"');
  });

  it('samples only what a filter matches, and says when the collection had fewer', async () => {
    const { analysis } = service();
    const result = await analyze(analysis, 10_000, '{ kind: "odd" }');
    expect(result.sampled).toBe(1_000);
    expect(result.stoppedBy).toBe('end');
    expect(result.fields.find((field) => field.path === 'kind')?.top).toEqual([
      { value: '"odd"', count: 1_000 },
    ]);
  });

  it('refuses a filter that does not parse, giving only its position', async () => {
    const { analysis } = service();
    await expect(analyze(analysis, 100, `{ email: "${SECRET}" `)).rejects.toMatchObject({
      code: 'INVALID_QUERY',
      message: expect.not.stringContaining(SECRET) as unknown,
    });
  });

  it('logs counts, never paths or values', async () => {
    const { analysis, logger } = service();
    await analyze(analysis, 100);
    const logged = JSON.stringify(
      [logger.debug, logger.info, logger.warn, logger.error].flatMap(
        (method) => vi.mocked(method).mock.calls,
      ),
    );
    expect(logged).toContain('query.schema_analyzed');
    for (const hidden of [SECRET, 'email', 'people', 'odd']) expect(logged).not.toContain(hidden);
  });
});
