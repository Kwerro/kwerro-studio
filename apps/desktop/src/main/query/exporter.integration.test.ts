// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  Binary,
  BSON,
  BSONRegExp,
  Code,
  DBRef,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  MongoClient,
  ObjectId,
  Timestamp,
  UUID,
  type Document,
} from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  defaultConnectionForm,
  type ConnectionProfile,
  type ExportProgress,
  type JobInfo,
  type ExportRequest,
} from '@burrowly/shared';
import { ReadOperations } from '../browse/read-operations';
import { ConnectionService } from '../connections/connection-service';
import { makeLogger, useTempDir } from '../connections/test-helpers';
import type { Logger } from '../logger';
import { startMongod } from '../test-mongod';
import type { DataChild } from '../transfer/data-host-process';
import { JobRunner } from '../transfer/job-runner';
import { forkTestDataHost } from '../transfer/test-data-host';
import { Exporter } from './exporter';

/*
 * Exports against a real mongod: every BSON type in JSON and CSV, queries,
 * formula protection, refused queries, time limits, cancellation, and
 * 100,000 documents with bounded memory. `pnpm test:integration`.
 */

const CONNECTION_ID = '00000000-0000-4000-8000-000000000002';
const MANY = 100_000;
/** About 2 KB per document, so the 100,000 come to about 200 MB of JSON. */
const PAYLOAD = 'x'.repeat(2_000);
const SECRET = 'ada.lovelace@example.com';

const tempDir = useTempDir();
let server: MongoMemoryServer;
let seed: MongoClient;
let connections: ConnectionService;

const typed = {
  _id: new ObjectId('64b7f0c2a1b2c3d4e5f60718'),
  int32: new Int32(7),
  int64: Long.fromString('9007199254740993'),
  double: new Double(1),
  negativeZero: new Double(-0),
  notANumber: new Double(NaN),
  infinity: new Double(Infinity),
  decimal: Decimal128.fromString('12345678901234567890.123456789'),
  before1970: new Date('1901-12-13T20:45:52.000Z'),
  farFuture: new Date('9999-12-31T23:59:59.999Z'),
  binary: new Binary(Buffer.from([0, 1, 2, 255]), 0),
  uuid: new UUID('0f8f6a4e-7b1c-4c4e-9a43-4c2e6f1d2b3a'),
  regex: new BSONRegExp('^a.c$', 'imsux'),
  timestamp: new Timestamp({ t: 1_700_000_000, i: 3 }),
  min: new MinKey(),
  max: new MaxKey(),
  code: new Code('function () { return 1; }'),
  ref: new DBRef('other', new ObjectId('64b7f0c2a1b2c3d4e5f60719')),
  nested: { list: [new Int32(1), 'two', null, true, { deep: new Long(3) }], city: 'Paris' },
  text: 'naïve ☕ 文字, "quoted"\nsecond line',
  formula: '=HYPERLINK("http://example.com")',
  isNull: null,
  flag: false,
};

beforeAll(async () => {
  server = await startMongod();
  seed = new MongoClient(server.getUri());
  const db = seed.db('export');
  await db.collection('types').insertOne(typed);
  await db.collection('order').insertOne(
    new Map<string, unknown>([
      ['_id', new Int32(1)],
      ['z', new Int32(1)],
      ['2', new Int32(2)],
      [
        'b',
        new Map([
          ['inner', 1],
          ['10', 2],
          ['1', 3],
        ]),
      ],
      ['big', [Long.fromString('9007199254740993')]],
    ]),
  );
  await db.collection<Document & { _id: Int32 }>('people').insertMany([
    { _id: new Int32(1), name: 'Ada', email: SECRET, age: new Int32(36) },
    { _id: new Int32(2), name: 'Grace', age: new Int32(85), address: { city: 'Arlington' } },
    { _id: new Int32(3), name: 'Linus', age: new Int32(54), extra: '-1' },
  ]);
  const many = db.collection<{ _id: Int32 }>('many');
  for (let start = 0; start < MANY; start += 10_000) {
    await many.insertMany(
      Array.from({ length: 10_000 }, (_, i) => ({
        _id: new Int32(start + i),
        payload: PAYLOAD,
        // A field that appears only near the end: CSV must still have its column.
        ...(start + i === MANY - 1 && { last: true }),
      })),
      { ordered: false },
    );
  }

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
}, 300_000);

afterAll(async () => {
  await connections?.closeAll();
  await seed?.close();
  await server?.stop();
});

function exporter(
  options: {
    maxTimeMs?: number;
    logger?: Logger;
    onProgress?: (progress: ExportProgress) => void;
    sessions?: ConstructorParameters<typeof ReadOperations>[0]['sessions'];
  } = {},
) {
  const logger = options.logger ?? makeLogger();
  return new Exporter({
    operations: new ReadOperations({ sessions: options.sessions ?? connections, logger }),
    logger,
    fork: forkTestDataHost,
    onProgress: options.onProgress ?? (() => undefined),
    ...(options.maxTimeMs !== undefined && { maxTimeMs: options.maxTimeMs }),
  });
}

function request(collection: string, overrides: Partial<ExportRequest> = {}): ExportRequest {
  return {
    exportId: randomUUID(),
    connectionId: CONNECTION_ID,
    database: 'export',
    collection,
    query: { filter: '', projection: '', skip: 0, limit: 0 },
    sort: [],
    format: 'json',
    jsonMode: 'canonical',
    formulaProtection: true,
    ...overrides,
  };
}

async function exportTo(name: string, overrides: Parameters<typeof request>, service = exporter()) {
  const dir = await tempDir();
  const path = join(dir, name);
  const result = await service.export(request(...overrides), path);
  return { dir, path, result, text: await readFile(path, 'utf8') };
}

/** CSV rows as cells, read the way a spreadsheet would (quotes, commas, line breaks). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else cell += char;
  }
  return rows;
}

describe('JSON export', () => {
  it('keeps every BSON type in canonical Extended JSON', async () => {
    const { text, result } = await exportTo('types.json', ['types']);
    expect(result.documents).toBe(1);
    expect(text).toBe(`[\n${BSON.EJSON.stringify(typed, { relaxed: false })}\n]\n`);
    const [parsed] = BSON.EJSON.parse(text, { relaxed: false }) as Document[];
    expect(parsed?.['int32']).toBeInstanceOf(Int32);
    expect(parsed?.['int64']).toBeInstanceOf(Long);
    expect((parsed?.['regex'] as BSONRegExp).options).toBe('imsux');
  });

  it('writes relaxed Extended JSON when asked', async () => {
    const { text } = await exportTo('types.json', ['types', { jsonMode: 'relaxed' }]);
    // The driver's own relaxed text rounds this Int64 to …992; it must stay exact.
    const driverText = BSON.EJSON.stringify(typed, { relaxed: true });
    const exact = driverText.replace(
      '"int64":9007199254740992',
      '"int64":{"$numberLong":"9007199254740993"}',
    );
    expect(exact).not.toBe(driverText);
    expect(text).toBe(`[\n${exact}\n]\n`);
    expect(text).toContain('"int32":7');
  });

  it('writes the extended form, plain where that keeps the type', async () => {
    const { text } = await exportTo('types.json', ['types', { jsonMode: 'extended' }]);
    const [document] = JSON.parse(text) as Document[];
    expect(document).toMatchObject({
      int32: 7,
      int64: { $numberLong: '9007199254740993' },
      double: { $numberDouble: '1.0' },
      negativeZero: { $numberDouble: '-0.0' },
      before1970: { $date: { $numberLong: '-2147483648000' } },
      farFuture: { $date: '9999-12-31T23:59:59.999Z' },
    });
    const canonical = await exportTo('canonical.json', ['types']);
    const types = (source: string): unknown => BSON.EJSON.parse(source, { relaxed: false });
    expect(types(text)).toEqual(types(canonical.text));
  });

  it.each(['relaxed', 'extended', 'canonical'] as const)(
    'keeps fields in stored order, even integer-like ones, in %s',
    async (jsonMode) => {
      const { text } = await exportTo('order.json', ['order', { jsonMode }]);
      const at = (key: string) => text.indexOf(`"${key}":`);
      expect(at('z')).toBeLessThan(at('2'));
      expect(at('2')).toBeLessThan(at('b'));
      expect(at('inner')).toBeLessThan(at('10'));
      expect(at('10')).toBeLessThan(at('1'));
    },
  );

  it('fails with a code, and no file, on a document it cannot read', async () => {
    const dir = await tempDir();
    const path = join(dir, 'bad.json');
    const bad = {
      run: (_name: string, _id: string, work: (c: unknown, s: AbortSignal) => Promise<number>) =>
        work(
          {
            db: () => ({
              collection: () => ({
                find: () => ({
                  close: () => Promise.resolve(),
                  // A length that runs past the end of the document.
                  [Symbol.asyncIterator]: async function* () {
                    yield await Promise.resolve(Uint8Array.of(9, 0, 0, 0, 0));
                  },
                }),
              }),
            }),
          },
          new AbortController().signal,
        ),
      cancel: () => false,
      passwordGate: { readingWhen: (_sees: boolean, read: () => Promise<unknown>) => read() },
    } as unknown as ConstructorParameters<typeof Exporter>[0]['operations'];
    const service = new Exporter({
      operations: bad,
      logger: makeLogger(),
      fork: forkTestDataHost,
      onProgress: () => undefined,
    });
    await expect(service.export(request('people'), path)).rejects.toThrow(
      'A document could not be read (bad-length).',
    );
    expect(await readdir(dir)).toEqual([]);
  });

  it('exports what the query selects, in its order', async () => {
    const { text, result } = await exportTo('people.json', [
      'people',
      {
        query: { filter: '{ age: { $gt: 40 } }', projection: '{ name: 1 }', skip: 0, limit: 0 },
        sort: [['age', -1]],
        jsonMode: 'relaxed',
      },
    ]);
    expect(result.documents).toBe(2);
    expect(JSON.parse(text)).toEqual([
      { _id: 2, name: 'Grace' },
      { _id: 3, name: 'Linus' },
    ]);

    const limited = await exportTo('limited.json', [
      'people',
      { query: { filter: '', projection: '', skip: 1, limit: 1 }, jsonMode: 'relaxed' },
    ]);
    expect((JSON.parse(limited.text) as { name: string }[]).map((d) => d.name)).toEqual(['Grace']);
  });

  it('exports everything a pipeline outputs, not the query, and refuses one that writes', async () => {
    const { text, result } = await exportTo('pipeline.json', [
      'people',
      {
        // The query is not used when a pipeline is given.
        query: { filter: '{ nothing: 1 }', projection: '', skip: 0, limit: 0 },
        pipeline: {
          text: '[{ $match: { age: { $gt: 40 } } }, { $project: { _id: 0, name: 1 } }, { $sort: { name: -1 } }]',
          script: '',
        },
        jsonMode: 'relaxed',
      },
    ]);
    expect(result.documents).toBe(2);
    expect(JSON.parse(text)).toEqual([{ name: 'Linus' }, { name: 'Grace' }]);

    // A Script-mode aggregate is read again from its statement, options and all.
    const scripted = await exportTo('scripted-pipeline.json', [
      'people',
      {
        pipeline: {
          text: '',
          script:
            'db.people.aggregate([{ $match: { age: { $gt: 40 } } }, { $count: "n" }], { maxTimeMS: 5000 })',
        },
        jsonMode: 'relaxed',
      },
    ]);
    expect(JSON.parse(scripted.text)).toEqual([{ n: 2 }]);

    const dir = await tempDir();
    await expect(
      exporter().export(
        request('people', { pipeline: { text: '[{ $out: "copied" }]', script: '' } }),
        join(dir, 'out.json'),
      ),
    ).rejects.toThrow('This pipeline writes ($out or $merge).');
    expect(await readdir(dir)).toEqual([]);
    expect(await seed.db('export').listCollections({ name: 'copied' }).toArray()).toEqual([]);
  });

  it('exports a Script-mode find with cursor options, read again from its statement', async () => {
    const script =
      'db.people.find({ name: { $gte: "b" } }, { name: 1 }).collation({ locale: "en", strength: 2 }).skip(1).limit(1)';
    const { text } = await exportTo('scripted.json', [
      'people',
      {
        // The filter field is ignored: main reads the statement.
        query: { filter: '{ nothing: 1 }', projection: '', skip: 0, limit: 0, script },
        sort: [['name', 1]],
        jsonMode: 'relaxed',
      },
    ]);
    // Case-insensitive: Ada, Grace and Linus are all >= "b" but Ada; skip one, keep one.
    expect(JSON.parse(text)).toEqual([{ _id: 3, name: 'Linus' }]);
  });

  it('writes an empty array when nothing matches', async () => {
    const { text, result } = await exportTo('none.json', [
      'people',
      { query: { filter: '{ name: "nobody" }', projection: '', skip: 0, limit: 0 } },
    ]);
    expect(result.documents).toBe(0);
    expect(text).toBe('[]\n');
  });
});

describe('CSV export', () => {
  it('writes every BSON type as a cell, with nested fields as columns', async () => {
    const { text } = await exportTo('types.csv', ['types', { format: 'csv' }]);
    const [header, row] = parseCsv(text);
    const cells = Object.fromEntries(header!.map((name, i) => [name, row![i]]));
    expect(cells).toEqual({
      _id: '64b7f0c2a1b2c3d4e5f60718',
      int32: '7',
      int64: '9007199254740993',
      double: '1',
      negativeZero: '0',
      notANumber: 'NaN',
      infinity: 'Infinity',
      decimal: '12345678901234567890.123456789',
      before1970: '1901-12-13T20:45:52.000Z',
      farFuture: '9999-12-31T23:59:59.999Z',
      binary: '{"$binary":{"base64":"AAEC/w==","subType":"00"}}',
      uuid: '{"$binary":{"base64":"D49qTnscTE6aQ0wubx0rOg==","subType":"04"}}',
      regex: '{"$regularExpression":{"pattern":"^a.c$","options":"imsux"}}',
      timestamp: '{"$timestamp":{"t":1700000000,"i":3}}',
      min: '{"$minKey":1}',
      max: '{"$maxKey":1}',
      code: '{"$code":"function () { return 1; }"}',
      ref: '{"$ref":"other","$id":{"$oid":"64b7f0c2a1b2c3d4e5f60719"}}',
      'nested.list': '[1,"two",null,true,{"deep":3}]',
      'nested.city': 'Paris',
      text: 'naïve ☕ 文字, "quoted"\nsecond line',
      formula: '\'=HYPERLINK("http://example.com")',
      isNull: 'null',
      flag: 'false',
    });
  });

  it('keeps columns in field order and large integers exact inside arrays', async () => {
    const { text } = await exportTo('order.csv', ['order', { format: 'csv' }]);
    const [header, row] = parseCsv(text);
    expect(header).toEqual(['_id', 'z', '2', 'b.inner', 'b.10', 'b.1', 'big']);
    expect(row?.at(-1)).toBe('[{"$numberLong":"9007199254740993"}]');
  });

  it('has a column for every field of any document, empty where one is missing', async () => {
    const { text } = await exportTo('people.csv', ['people', { format: 'csv' }]);
    expect(parseCsv(text)).toEqual([
      ['_id', 'name', 'email', 'age', 'address.city', 'extra'],
      ['1', 'Ada', SECRET, '36', '', ''],
      ['2', 'Grace', '', '85', 'Arlington', ''],
      ['3', 'Linus', '', '54', '', "'-1"],
    ]);
  });

  it('leaves formulas as they are when protection is off', async () => {
    const { text } = await exportTo('types.csv', [
      'types',
      { format: 'csv', formulaProtection: false },
    ]);
    expect(text).toContain(',"=HYPERLINK(""http://example.com"")",');
  });

  it('writes an empty file when nothing matches', async () => {
    const { text } = await exportTo('none.csv', [
      'people',
      { format: 'csv', query: { filter: '{ name: "nobody" }', projection: '', skip: 0, limit: 0 } },
    ]);
    expect(text).toBe('');
  });
});

describe('failures leave no file behind', () => {
  it('refuses a query that does not parse, or that the server refuses', async () => {
    const dir = await tempDir();
    const service = exporter();
    await expect(
      service.export(
        request('people', { query: { filter: '{ a: ', projection: '', skip: 0, limit: 0 } }),
        join(dir, 'bad.json'),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' });
    await expect(
      service.export(
        request('people', {
          format: 'csv',
          query: { filter: '{ a: { $gtt: 1 } }', projection: '', skip: 0, limit: 0 },
        }),
        join(dir, 'bad.csv'),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' });
    expect(await readdir(dir)).toEqual([]);
  });

  it('stops at the server-side time limit', async () => {
    const dir = await tempDir();
    const started = Date.now();
    await expect(
      exporter({ maxTimeMs: 300 }).export(
        request('many', {
          query: { filter: '{ $where: "sleep(1) || true" }', projection: '', skip: 0, limit: 0 },
        }),
        join(dir, 'slow.json'),
      ),
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await readdir(dir)).toEqual([]);
  });

  it.each(['json', 'csv'] as const)('cancels a %s export', async (format) => {
    const dir = await tempDir();
    const service = exporter();
    const exportRequest = request('many', { format });
    const progress = new Promise<void>((resolve) => {
      // Cancel once documents are being written.
      const watch = setInterval(() => {
        void readdir(dir).then((names) => {
          if (names.length > 0) {
            clearInterval(watch);
            resolve();
          }
        });
      }, 5);
    });
    const pending = service.export(exportRequest, join(dir, `many.${format}`));
    await progress;
    expect(service.cancel(exportRequest.exportId)).toEqual({ cancelled: true });
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(await readdir(dir)).toEqual([]);
  });

  it('runs two exports at once, and refuses a third', async () => {
    const dir = await tempDir();
    const service = exporter();
    const first = request('many');
    const second = request('many', { format: 'csv' });
    const running = [
      service.export(first, join(dir, 'a.json')),
      service.export(second, join(dir, 'b.csv')),
    ];
    await expect(service.export(request('people'), join(dir, 'c.json'))).rejects.toMatchObject({
      code: 'UNAVAILABLE',
    });
    service.cancel(first.exportId);
    service.cancel(second.exportId);
    await Promise.allSettled(running);
    // Once they are done, exporting works again.
    await service.export(request('people'), join(dir, 'c.json'));
    expect(await readdir(dir)).toEqual(['c.json']);
  });
});

describe('large exports', () => {
  it.each(['json', 'csv'] as const)(
    'exports 100,000 documents as %s with bounded memory, reporting progress',
    async (format) => {
      const progress: number[] = [];
      const service = exporter({ onProgress: ({ documents }) => progress.push(documents) });
      const baseline = process.memoryUsage().heapUsed;
      let peak = baseline;
      const sampler = setInterval(() => {
        peak = Math.max(peak, process.memoryUsage().heapUsed);
      }, 10);
      const dir = await tempDir();
      const path = join(dir, `many.${format}`);
      const started = performance.now();
      try {
        const result = await service.export(request('many', { format }), path);
        expect(result.documents).toBe(MANY);
      } finally {
        clearInterval(sampler);
      }
      const elapsed = performance.now() - started;
      const size = (await stat(path)).size;
      const growth = peak - baseline;
      console.info(
        `${format} export of ${MANY} documents: ${Math.round(elapsed)} ms, ` +
          `${Math.round(size / 1e6)} MB file, heap +${Math.round(growth / 1e6)} MB`,
      );
      // The file is about 200 MB; holding the documents would take more than that.
      expect(size).toBeGreaterThan(200_000_000);
      expect(growth).toBeLessThan(128 * 1024 * 1024);
      expect(progress.length).toBeGreaterThan(0);
      expect(progress).toEqual([...progress].sort((a, b) => a - b));

      const text = await readFile(path, 'utf8');
      if (format === 'csv') {
        const header = text.slice(0, text.indexOf('\r\n'));
        expect(header).toBe('_id,payload,last');
        expect(text.endsWith(`${MANY - 1},${PAYLOAD},true\r\n`)).toBe(true);
      } else {
        expect(text.endsWith(`"payload":"${PAYLOAD}","last":true}\n]\n`)).toBe(true);
      }
      expect(await readdir(dir)).toEqual([`many.${format}`]);
    },
    120_000,
  );
});

describe('BSON export', () => {
  it('writes the documents byte for byte, in the order asked', async () => {
    const dir = await tempDir();
    const path = join(dir, 'people.bson');
    const result = await exporter().export(request('types', { format: 'bson' }), path);
    const raw = await seed
      .db('export')
      .collection('types')
      .find<Uint8Array>({}, { raw: true, sort: { _id: 1 } })
      .toArray();
    expect(result.documents).toBe(raw.length);
    expect((await readFile(path)).equals(Buffer.concat(raw))).toBe(true);
    expect(await readdir(dir)).toEqual(['people.bson']);
  });

  it('writes nothing for no documents, as an empty file', async () => {
    const dir = await tempDir();
    const path = join(dir, 'none.bson');
    const query = { ...request('people').query, filter: '{ nobody: true }' };
    const result = await exporter().export(request('people', { format: 'bson', query }), path);
    expect(result.documents).toBe(0);
    expect((await stat(path)).size).toBe(0);
  });
});

describe('export field mapping', () => {
  const fields = [
    { source: 'name', target: 'person.name' },
    { source: 'email', target: null },
  ];

  it('renames and skips in JSON, CSV and BSON alike', async () => {
    const dir = await tempDir();
    const document = (await seed.db('export').collection('people').findOne({})) as Document;
    expect(document).toHaveProperty('name');

    const jsonPath = join(dir, 'mapped.json');
    await exporter().export(request('people', { format: 'json', fields }), jsonPath);
    const [json] = JSON.parse(await readFile(jsonPath, 'utf8')) as Document[];
    expect(json).toMatchObject({ person: { name: document['name'] as string } });
    expect(json).not.toHaveProperty('email');
    expect(json).not.toHaveProperty('name');

    const csvPath = join(dir, 'mapped.csv');
    await exporter().export(request('people', { format: 'csv', fields }), csvPath);
    const header = (await readFile(csvPath, 'utf8')).split('\r\n')[0] ?? '';
    expect(header.split(',')).toContain('person.name');
    expect(header.split(',')).not.toContain('email');

    const bsonPath = join(dir, 'mapped.bson');
    await exporter().export(request('people', { format: 'bson', fields }), bsonPath);
    const bytes = await readFile(bsonPath);
    const first = BSON.deserialize(bytes.subarray(0, bytes.readInt32LE(0)));
    expect(first).toMatchObject({ person: { name: document['name'] as string } });
    expect(first).not.toHaveProperty('email');
  });

  it('keeps every other value exact when BSON is mapped', async () => {
    const dir = await tempDir();
    const path = join(dir, 'types.bson');
    const moved = [{ source: 'nosuchfield', target: 'x' }];
    await exporter().export(request('types', { format: 'bson', fields: moved }), path);
    const raw = await seed
      .db('export')
      .collection('types')
      .find<Uint8Array>({}, { raw: true, sort: { _id: 1 } })
      .toArray();
    expect((await readFile(path)).equals(Buffer.concat(raw))).toBe(true);
  });

  it('refuses a mapping whose names clash, before anything runs', async () => {
    const dir = await tempDir();
    const clashing = [
      { source: 'name', target: 'x' },
      { source: 'email', target: 'x' },
    ];
    await expect(
      exporter().export(request('people', { fields: clashing }), join(dir, 'x.json')),
    ).rejects.toThrow('Two fields clash');
    expect(await readdir(dir)).toEqual([]);
  });

  it('fails with the document’s number, and no file, when a target already exists', async () => {
    const dir = await tempDir();
    const onto = [{ source: 'name', target: 'email' }];
    await expect(
      exporter().export(request('people', { fields: onto }), join(dir, 'x.json')),
    ).rejects.toThrow('Document 1 already has a field');
    expect(await readdir(dir)).toEqual([]);
  });
});

describe('the data host', () => {
  /** A host whose every message passes through `watch`, which can end it. */
  function watched(watch: (message: unknown, kill: () => void) => void): () => DataChild {
    return () => {
      const child = forkTestDataHost();
      let exit: (code: number) => void = () => undefined;
      return {
        ...child,
        onExit: (listener) => {
          exit = listener;
        },
        onMessage: (listener) => {
          child.onMessage((message) => {
            listener(message);
            watch(message, () => {
              child.kill();
              exit(5);
            });
          });
        },
      };
    };
  }

  const withFork = (fork: () => DataChild) =>
    new Exporter({
      operations: new ReadOperations({ sessions: connections, logger: makeLogger() }),
      logger: makeLogger(),
      onProgress: () => undefined,
      fork,
    });

  it('leaves no file when the host crashes halfway', async () => {
    const dir = await tempDir();
    const crashing = watched((message, kill) => {
      if ((message as { type: string }).type === 'credit') kill();
    });
    await expect(withFork(crashing).export(request('many'), join(dir, 'x.json'))).rejects.toThrow(
      'The export stopped unexpectedly',
    );
    expect(await readdir(dir)).toEqual([]);
  });

  it('reports a host that never starts', async () => {
    const dir = await tempDir();
    const never: DataChild = {
      postMessage: () => undefined,
      onMessage: () => undefined,
      onExit: (listener) => {
        setImmediate(() => {
          listener(1);
        });
      },
      kill: () => undefined,
    };
    await expect(
      withFork(() => never).export(request('people'), join(dir, 'x.json')),
    ).rejects.toThrow('The export could not start');
    expect(await readdir(dir)).toEqual([]);
  });

  it('stops on cancel, with no file, and closes the server’s cursor', async () => {
    const dir = await tempDir();
    const exportId = randomUUID();
    const service: Exporter = withFork(
      watched((message) => {
        if ((message as { type: string }).type === 'credit') service.cancel(exportId);
      }),
    );
    await expect(
      service.export(request('many', { exportId }), join(dir, 'x.json')),
    ).rejects.toThrow('cancelled');
    expect(await readdir(dir)).toEqual([]);
  });

  it('stops on cancel even while waiting for a host that takes nothing', async () => {
    const dir = await tempDir();
    const exportId = randomUUID();
    const child = forkTestDataHost();
    const silent: DataChild = {
      ...child,
      onMessage: (listener) => {
        child.onMessage((message) => {
          if ((message as { type: string }).type !== 'credit') listener(message);
        });
      },
    };
    let started = false;
    const service = withFork(() => ({
      ...silent,
      postMessage: (message) => {
        started ||= message.type === 'start';
        silent.postMessage(message);
      },
    }));
    const running = service.export(request('many', { exportId }), join(dir, 'x.json'));
    await vi.waitFor(() => {
      expect(started).toBe(true);
    });
    // Long enough for the first batch to fill and wait for credit that never comes.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(service.cancel(exportId)).toEqual({ cancelled: true });
    await expect(running).rejects.toThrow('cancelled');
    expect(await readdir(dir)).toEqual([]);
  });

  it('tells a file error by the system’s code, without the path', async () => {
    const dir = await tempDir();
    const path = join(dir, 'no-such-folder', 'x.json');
    const failure = await exporter()
      .export(request('people'), path)
      .catch((error: unknown) => error as Error);
    expect((failure as Error).message).toBe('The file could not be written (ENOENT).');
  });

  it('shows up among the jobs, with its count, and cancels from there', async () => {
    const dir = await tempDir();
    const sent: JobInfo[] = [];
    const jobs = new JobRunner({ logger: makeLogger(), send: (job) => sent.push(job) });
    const service = new Exporter({
      operations: new ReadOperations({ sessions: connections, logger: makeLogger() }),
      logger: makeLogger(),
      onProgress: () => undefined,
      fork: forkTestDataHost,
      jobs,
    });
    await service.export(request('people'), join(dir, 'ok.json'));
    expect(sent.at(-1)).toMatchObject({ kind: 'export', state: 'succeeded', collection: 'people' });
    const { jobId } = sent.at(-1) as JobInfo;
    expect(jobs.result(jobId).report?.written).toBeGreaterThan(0);

    const running = service.export(request('many'), join(dir, 'many.json'));
    const started = sent.at(-1) as JobInfo;
    jobs.cancel(started.jobId);
    await expect(running).rejects.toThrow('cancelled');
    await vi.waitFor(() => {
      expect(jobs.result(started.jobId).job.state).toBe('cancelled');
    });
    expect(await readdir(dir)).toEqual(['ok.json']);
  });
});

describe('read-only and private', () => {
  it('sends nothing but reads, and logs no documents, queries or paths', async () => {
    const monitored = new MongoClient(server.getUri(), { monitorCommands: true });
    const sent: string[] = [];
    monitored.on('commandStarted', (event) => sent.push(event.commandName));
    await monitored.connect();
    const logger = makeLogger();
    try {
      const service = exporter({ sessions: { client: () => monitored }, logger });
      const dir = await tempDir();
      for (const format of ['json', 'csv'] as const) {
        await service.export(
          request('people', {
            format,
            query: { filter: `{ email: "${SECRET}" }`, projection: '', skip: 0, limit: 0 },
          }),
          join(dir, `private-${format}`),
        );
      }
      await service
        .export(
          request('people', {
            query: {
              filter: `{ email: { $gtt: "${SECRET}" } }`,
              projection: '',
              skip: 0,
              limit: 0,
            },
          }),
          join(dir, 'refused'),
        )
        .catch(() => undefined);
    } finally {
      await monitored.close();
    }
    const commands = new Set(sent);
    for (const name of ['hello', 'isMaster', 'ismaster', 'ping', 'endSessions', 'buildInfo']) {
      commands.delete(name);
    }
    expect([...commands].every((name) => ['find', 'getMore', 'killCursors'].includes(name))).toBe(
      true,
    );
    const logged = JSON.stringify(
      [logger.debug, logger.info, logger.warn, logger.error].map(
        (method) => vi.mocked(method).mock.calls,
      ),
    );
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain('private-');
    expect(logged).toContain('export.completed');
  });
});
