// SPDX-License-Identifier: GPL-3.0-or-later

import { BSON, MongoClient, type Collection, type Document } from 'mongodb';
import { type MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseQueryDocument } from '@burrowly/core';
import { toDriverDocument } from './to-driver';
import { startMongod } from '../test-mongod';

/*
 * Query text against a real mongod: every BSON type written as query text
 * reaches the server as exactly that type, and matches exactly the documents
 * it should. `pnpm test:integration`.
 */

/** One field per BSON type, as a user would type it, and its canonical form. */
const VALUES: [field: string, text: string, canonical: unknown][] = [
  ['oid', 'ObjectId("64b7f0f0f0f0f0f0f0f0f0f0")', { $oid: '64b7f0f0f0f0f0f0f0f0f0f0' }],
  ['int32', 'NumberInt(7)', { $numberInt: '7' }],
  ['plainInt', '42', { $numberInt: '42' }],
  ['int64', 'NumberLong("9007199254740993")', { $numberLong: '9007199254740993' }],
  ['bigLiteral', '9007199254740993', { $numberLong: '9007199254740993' }],
  ['double', '1.5', { $numberDouble: '1.5' }],
  ['wholeDouble', 'Double(2)', { $numberDouble: '2.0' }],
  ['negativeZero', '-0.0', { $numberDouble: '-0.0' }],
  ['nan', 'NaN', { $numberDouble: 'NaN' }],
  ['infinity', '-Infinity', { $numberDouble: '-Infinity' }],
  [
    'decimal',
    'NumberDecimal("12345678901234567890.123456789")',
    { $numberDecimal: '12345678901234567890.123456789' },
  ],
  [
    'date',
    'ISODate("2024-05-01T10:30:00.250Z")',
    { $date: { $numberLong: String(Date.UTC(2024, 4, 1, 10, 30, 0, 250)) } },
  ],
  [
    'ancientDate',
    '{ $date: { $numberLong: "-62135596800000" } }',
    { $date: { $numberLong: '-62135596800000' } },
  ],
  [
    'uuid',
    'UUID("0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a")',
    { $binary: { base64: 'D49qTnscTE6aQ0wubx0rOg==', subType: '04' } },
  ],
  ['binary', 'BinData(128, "AQI=")', { $binary: { base64: 'AQI=', subType: '80' } }],
  ['regex', '/^a.c$/imsx', { $regularExpression: { pattern: '^a.c$', options: 'imsx' } }],
  ['timestamp', 'Timestamp(1700000000, 3)', { $timestamp: { t: 1700000000, i: 3 } }],
  ['min', 'MinKey()', { $minKey: 1 }],
  ['max', 'MaxKey()', { $maxKey: 1 }],
  ['code', '{ $code: "function () { return 1; }" }', { $code: 'function () { return 1; }' }],
  [
    'scopedCode',
    '{ $code: "x", $scope: { a: 1 } }',
    { $code: 'x', $scope: { a: { $numberInt: '1' } } },
  ],
  ['symbol', '{ $symbol: "s" }', { $symbol: 's' }],
  ['text', "'naïve ☕ 😀'", 'naïve ☕ 😀'],
  ['bool', 'true', true],
  ['nil', 'null', null],
  [
    'list',
    '[1, "two", { deep: NumberLong(3) }]',
    [{ $numberInt: '1' }, 'two', { deep: { $numberLong: '3' } }],
  ],
];

/** Values close to each one above, which a filter must not mistake for it. */
const DECOYS = `{
  oid: ObjectId("64b7f0f0f0f0f0f0f0f0f0f1"),
  int32: NumberInt(8),
  plainInt: 43,
  int64: NumberLong("9007199254740992"),
  bigLiteral: NumberLong("9007199254740992"),
  double: 1.25,
  wholeDouble: 3.0,
  negativeZero: 1.0,
  nan: 0.0,
  infinity: Infinity,
  decimal: NumberDecimal("12345678901234567890.12345679"),
  date: ISODate("2024-05-01T10:30:00.251Z"),
  ancientDate: ISODate("0001-01-02"),
  uuid: UUID("0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3b"),
  binary: BinData(0, "AQI="),
  regex: /^a.c$/i,
  timestamp: Timestamp(1700000000, 4),
  min: MaxKey(),
  max: MinKey(),
  code: { $code: "function () { return 2; }" },
  scopedCode: { $code: "x", $scope: { a: 2 } },
  symbol: { $symbol: "t" },
  text: 'naive',
  bool: false,
  nil: 0,
  list: [1, "two", { deep: NumberLong(4) }],
}`;

function parsed(text: string): Document {
  const result = parseQueryDocument(text);
  if (!result.ok) throw new Error(`${result.error.code} at ${result.error.offset}`);
  return toDriverDocument(result.value);
}

let server: MongoMemoryServer;
let client: MongoClient;
let values: Collection;

beforeAll(async () => {
  server = await startMongod();
  client = new MongoClient(server.getUri());
  values = client.db('query').collection('values');
  // The test seeds data with the parser's own output; the app itself never writes.
  const fields = VALUES.map(([field, text]) => `${field}: ${text}`).join(',\n');
  await values.insertOne({ _id: 'typed' as never, ...parsed(`{ ${fields} }`) });
  await values.insertOne({ _id: 'decoy' as never, ...parsed(DECOYS) });

  const sizes = client.db('query').collection('sizes');
  // Written with explicit field order: "2" before w, then w before "2".
  await sizes.insertOne({
    _id: 'two-first' as never,
    size: new Map<string, unknown>([
      ['2', 1],
      ['w', 3],
    ]),
  });
  await sizes.insertOne({
    _id: 'w-first' as never,
    size: new Map<string, unknown>([
      ['w', 3],
      ['2', 1],
    ]),
  });
});

afterAll(async () => {
  await client?.close();
  await server?.stop();
});

describe('query values against mongod', () => {
  it('stores every type exactly as typed', async () => {
    const stored = await values.findOne(
      { _id: 'typed' as never },
      { promoteValues: false, promoteLongs: false, promoteBuffers: false, bsonRegExp: true },
    );
    const canonical = JSON.parse(BSON.EJSON.stringify(stored, { relaxed: false })) as Record<
      string,
      unknown
    >;
    for (const [field, , expected] of VALUES) {
      expect({ field, value: canonical[field] }).toEqual({ field, value: expected });
    }
  });

  it.each(VALUES)('a filter on %s matches exactly the typed document', async (field, text) => {
    const filter = parsed(`{ ${field}: { $eq: ${text} } }`);
    const ids = await values.find(filter, { projection: { _id: 1 } }).toArray();
    expect(ids.map(({ _id }) => _id)).toEqual(['typed']);
  });

  it('matches $in, $type and regex filters', async () => {
    const count = (text: string) => values.countDocuments(parsed(text));
    expect(await count('{ int64: { $in: [NumberLong("9007199254740993"), 5] } }')).toBe(1);
    expect(await count('{ int64: { $type: "long" } }')).toBe(2);
    expect(await count('{ text: /^naï/ }')).toBe(1);
    expect(await count('{ "list.deep": NumberLong(3) }')).toBe(1);
    expect(await count('{ list.deep: { $gte: 3 } }')).toBe(2);
    expect(await count('{ $or: [{ bool: true }, { nil: 0 }] }')).toBe(2);
    expect(
      await count(
        '{ date: { $gte: new Date("2024-05-01T00:00:00Z"), $lt: ISODate("2024-05-02") } }',
      ),
    ).toBe(2);
  });

  it('keeps the field order of nested documents, so exact matches stay exact', async () => {
    const sizes = client.db('query').collection('sizes');
    const ids = async (text: string) =>
      (await sizes.find(parsed(text)).toArray()).map(({ _id }) => _id);
    expect(await ids('{ size: { "2": 1, w: 3 } }')).toEqual(['two-first']);
    expect(await ids('{ size: { w: 3, "2": 1 } }')).toEqual(['w-first']);
  });

  it('applies parsed projections', async () => {
    const [document] = await values
      .find(
        { _id: 'typed' as never },
        { projection: parsed('{ _id: 0, int32: 1, "list.deep": 1 }') },
      )
      .toArray();
    expect(document).toEqual({ int32: 7, list: [{ deep: 3 }] });
  });
});
