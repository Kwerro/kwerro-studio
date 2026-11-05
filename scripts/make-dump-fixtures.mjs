// SPDX-License-Identifier: GPL-3.0-or-later

/*
 * Makes the dump fixtures with the real MongoDB tools, which are never
 * shipped: tests read these files, so a format change in Burrowly's reader
 * shows up without the tools installed. Run from apps/desktop, as
 * `node ../../scripts/make-dump-fixtures.mjs mongodb://127.0.0.1:27017`.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

// The driver is a dependency of the desktop app, not of this folder.
const {
  Binary,
  BSONRegExp,
  Code,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  MongoClient,
  ObjectId,
  Timestamp,
} = createRequire(resolve('package.json'))('mongodb');

const uri = process.argv[2];
if (!uri) throw new Error('Give a mongodb:// address.');
const db = 'fixture';
const out = resolve('src/main/transfer/fixtures');

const client = await MongoClient.connect(uri);
const database = client.db(db);
await database.dropDatabase();

await database.collection('types').insertOne({
  _id: new Int32(1),
  int32: new Int32(1),
  int64: Long.fromString('9007199254740993'),
  double: new Double(1),
  negativeZero: new Double(-0),
  decimal: Decimal128.fromString('1.10'),
  date: new Date(-1000),
  objectId: new ObjectId('507f1f77bcf86cd799439011'),
  binary: new Binary(Buffer.from('hi'), 5),
  regex: new BSONRegExp('a', 'i'),
  timestamp: new Timestamp({ t: 1, i: 2 }),
  min: new MinKey(),
  max: new MaxKey(),
  code: new Code('x', { a: new Int32(1) }),
  nothing: null,
  nested: { z: new Int32(1), 2: new Int32(2), b: [new Int32(3), 'é😀'] },
});

const many = database.collection('many');
await many.insertMany(
  Array.from({ length: 300 }, (_, n) => ({ _id: new Int32(n), label: `item ${n}` })),
);
await many.createIndex({ label: 1 }, { unique: true, name: 'label_unique' });
await many.createIndex({ ttl: 1 }, { expireAfterSeconds: 60, name: 'ttl' });

await database.createCollection('capped', { capped: true, size: 4096 });
await database.createCollection('rules', {
  validator: { a: { $type: 'int' } },
  collation: { locale: 'en', strength: 2 },
});
await database.createCollection('empty');
await database.createCollection('sp ace/é');
await database.collection('sp ace/é').insertOne({ _id: new Int32(1) });
await database.createCollection('series', {
  timeseries: { timeField: 't', metaField: 'm' },
});
await database.collection('series').insertOne({ t: new Date(0), m: new Int32(1) });
await database.createCollection('view', { viewOn: 'many', pipeline: [{ $limit: 1 }] });
await client.close();

const dump = (...args) =>
  execFileSync('mongodump', ['--quiet', `--uri=${uri}`, `--db=${db}`, ...args]);

for (const name of ['dump', 'dump-gzip', 'fixture.archive', 'fixture.archive.gz']) {
  rmSync(join(out, name), { recursive: true, force: true });
}
mkdirSync(out, { recursive: true });
dump(`--out=${join(out, 'dump')}`);
dump(`--out=${join(out, 'dump-gzip')}`, '--gzip');
dump(`--archive=${join(out, 'fixture.archive')}`);
dump(`--archive=${join(out, 'fixture.archive.gz')}`, '--gzip');
