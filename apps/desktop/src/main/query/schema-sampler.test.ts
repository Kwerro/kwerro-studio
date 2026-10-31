// SPDX-License-Identifier: GPL-3.0-or-later

import {
  Binary,
  BSONRegExp,
  BSONSymbol,
  Code,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  ObjectId,
  Timestamp,
} from 'mongodb';
import { describe, expect, it } from 'vitest';
import { MAX_SCHEMA_FIELDS } from '@burrowly/shared';
import { SchemaCollector, fieldType } from './schema-sampler';

describe('fieldType', () => {
  it.each<[unknown, string]>([
    [new Int32(1), 'int'],
    [Long.fromNumber(1), 'long'],
    [new Double(1), 'double'],
    [Decimal128.fromString('1'), 'decimal'],
    [new ObjectId(), 'objectId'],
    [new Binary(Buffer.from([1]), 4), 'binData'],
    [new BSONRegExp('a', 'i'), 'regex'],
    [new Timestamp({ t: 1, i: 1 }), 'timestamp'],
    [new MinKey(), 'minKey'],
    [new MaxKey(), 'maxKey'],
    [new BSONSymbol('s'), 'symbol'],
    [new Code('x'), 'javascript'],
    [new Code('x', { a: 1 }), 'javascriptWithScope'],
    [new Date(0), 'date'],
    ['s', 'string'],
    [true, 'bool'],
    [null, 'null'],
    [undefined, 'undefined'],
    [[], 'array'],
    [{ a: 1 }, 'object'],
  ])('names %o as %s', (value, type) => {
    expect(fieldType(value)).toBe(type);
  });
});

describe('SchemaCollector', () => {
  it('collects dotted paths, array element fields, and mixed types', () => {
    const collector = new SchemaCollector();
    collector.add({
      _id: new Int32(1),
      name: 'a',
      address: { city: 'x' },
      tags: [{ k: 'v' }, 'plain'],
    });
    collector.add({ _id: new Int32(2), name: null, tags: [] });
    collector.add({ _id: 'three', address: 'unknown' });
    const { fields, sampled, truncated } = collector.result();
    expect(sampled).toBe(3);
    expect(truncated).toBe(false);
    const byPath = Object.fromEntries(fields.map((field) => [field.path, field]));
    expect(byPath['_id']).toEqual({
      path: '_id',
      count: 3,
      types: [
        { type: 'int', count: 2 },
        { type: 'string', count: 1 },
      ],
    });
    expect(byPath['name']?.types).toEqual([
      { type: 'string', count: 1 },
      { type: 'null', count: 1 },
    ]);
    expect(byPath['address']?.count).toBe(2);
    expect(byPath['address.city']).toMatchObject({
      count: 1,
      types: [{ type: 'string', count: 1 }],
    });
    expect(byPath['tags']).toMatchObject({ count: 2, types: [{ type: 'array', count: 2 }] });
    expect(byPath['tags.k']).toMatchObject({ count: 1 });
    // Most common paths first.
    expect(fields[0]?.path).toBe('_id');
  });

  it('counts a path once per document, however often an array repeats it', () => {
    const collector = new SchemaCollector();
    collector.add({ items: [{ sku: 'a' }, { sku: 'b' }, { sku: 'c' }] });
    expect(collector.result().fields.find((field) => field.path === 'items.sku')).toEqual({
      path: 'items.sku',
      count: 1,
      types: [{ type: 'string', count: 1 }],
    });
  });

  it('caps depth and the number of paths', () => {
    const deep: Record<string, unknown> = {};
    let level = deep;
    for (let i = 0; i < 15; i += 1) {
      const next: Record<string, unknown> = {};
      level['d'] = next;
      level = next;
    }
    const collector = new SchemaCollector();
    collector.add(deep);
    const deepest = Math.max(
      ...collector.result().fields.map((field) => field.path.split('.').length),
    );
    expect(deepest).toBe(10);
    expect(collector.result().truncated).toBe(true);

    const wide = new SchemaCollector();
    wide.add(
      Object.fromEntries(Array.from({ length: MAX_SCHEMA_FIELDS + 50 }, (_, i) => [`f${i}`, i])),
    );
    expect(wide.result().fields).toHaveLength(MAX_SCHEMA_FIELDS);
    expect(wide.result().truncated).toBe(true);
  });
});
