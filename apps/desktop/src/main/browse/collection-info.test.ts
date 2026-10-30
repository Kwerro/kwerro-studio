// SPDX-License-Identifier: GPL-3.0-or-later

import { Int32, Long } from 'mongodb';
import { describe, expect, it } from 'vitest';
import {
  toCollectionOptions,
  toCollectionStats,
  toIndexInfo,
  toIndexUsage,
} from './collection-info';

const storage = (overrides: Record<string, unknown> = {}) => ({
  count: 10,
  size: 1000,
  avgObjSize: 100,
  storageSize: 4096,
  freeStorageSize: 0,
  totalIndexSize: 8192,
  totalSize: 12288,
  nindexes: 2,
  indexSizes: { _id_: 4096, email_1: 4096 },
  capped: false,
  ...overrides,
});

describe('toCollectionStats', () => {
  it('reads one collection, whatever number type the sizes use', () => {
    const result = toCollectionStats([
      { storageStats: storage({ count: new Int32(10), size: Long.fromNumber(1000) }) },
    ]);
    expect(result.shards).toEqual([]);
    expect(result.stats).toMatchObject({ count: 10, size: 1000, nindexes: 2, capped: false });
  });

  it('keeps capped limits only for capped collections', () => {
    const capped = toCollectionStats([
      { storageStats: storage({ capped: true, max: 50, maxSize: 4096 }) },
    ]);
    expect(capped.stats).toMatchObject({ capped: true, max: 50, maxSize: 4096 });
    const plain = toCollectionStats([{ storageStats: storage({ max: 50 }) }]);
    expect(plain.stats.max).toBeUndefined();
  });

  it('sums shards and keeps each one', () => {
    const result = toCollectionStats([
      { shard: 'rs0', storageStats: storage() },
      { shard: 'rs1', storageStats: storage({ count: 30, size: 1000, indexSizes: { _id_: 100 } }) },
    ]);
    expect(result.shards.map((s) => s.shard)).toEqual(['rs0', 'rs1']);
    expect(result.stats).toMatchObject({
      count: 40,
      size: 2000,
      avgObjSize: 50,
      indexSizes: { _id_: 4196, email_1: 4096 },
    });
  });

  it('fills in what an older server leaves out', () => {
    const { stats } = toCollectionStats([{ storageStats: { count: 4, size: 400 } }]);
    expect(stats).toMatchObject({ avgObjSize: 100, totalSize: 0, nindexes: 0 });
    expect(stats.freeStorageSize).toBeUndefined();
  });
});

describe('toIndexInfo', () => {
  it('describes keys in order, flags and extra options', () => {
    const info = toIndexInfo(
      {
        v: 2,
        key: { lastName: 1, firstName: new Int32(-1), bio: 'text' },
        name: 'people',
        unique: true,
        partialFilterExpression: { age: { $gt: new Int32(18) } },
        weights: { bio: 5 },
      },
      { ops: 7, since: new Date('2026-10-30T00:00:00.000Z') },
    );
    expect(info).toEqual({
      name: 'people',
      key: [
        ['lastName', '1'],
        ['firstName', '-1'],
        ['bio', 'text'],
      ],
      unique: true,
      sparse: false,
      hidden: false,
      partialFilterExpression: '{"age":{"$gt":{"$numberInt":"18"}}}',
      otherOptions: '{"weights":{"bio":{"$numberInt":"5"}}}',
      usage: { ops: 7, since: '2026-10-30T00:00:00.000Z' },
    });
  });

  it('reads TTL indexes', () => {
    const info = toIndexInfo({ key: { at: 1 }, name: 'at_1', expireAfterSeconds: 3600 }, undefined);
    expect(info).toMatchObject({ expireAfterSeconds: 3600 });
    expect(info.otherOptions).toBeUndefined();
    expect(info.usage).toBeUndefined();
  });
});

describe('toIndexUsage', () => {
  it('adds usage up across shards and keeps the earliest start', () => {
    const usage = toIndexUsage([
      { name: '_id_', accesses: { ops: Long.fromNumber(3), since: new Date('2026-10-02') } },
      { name: '_id_', accesses: { ops: 4, since: new Date('2026-10-01') } },
      { name: 'broken' },
    ]);
    expect(usage.get('_id_')).toEqual({ ops: 7, since: new Date('2026-10-01') });
    expect(usage.has('broken')).toBe(false);
  });
});

describe('toCollectionOptions', () => {
  it('pulls validation rules out of the options', () => {
    const result = toCollectionOptions({
      name: 'people',
      type: 'collection',
      options: {
        validator: { $jsonSchema: { required: ['name'] } },
        validationLevel: 'moderate',
        validationAction: 'warn',
        collation: { locale: 'fr' },
      },
    });
    // The rest of the options, without what has its own field.
    expect(result.options).toBe('{"collation":{"locale":"fr"}}');
    expect(result).toMatchObject({
      type: 'collection',
      validator: '{"$jsonSchema":{"required":["name"]}}',
      validationLevel: 'moderate',
      validationAction: 'warn',
    });
  });

  it('describes a view', () => {
    const result = toCollectionOptions({
      name: 'adults',
      type: 'view',
      options: { viewOn: 'people', pipeline: [{ $match: { adult: true } }] },
    });
    expect(result).toMatchObject({
      type: 'view',
      viewOn: 'people',
      pipeline: '[{"$match":{"adult":true}}]',
    });
  });

  it('ignores validation settings it does not know', () => {
    const result = toCollectionOptions({ name: 'x', options: { validationLevel: 'future' } });
    expect(result).toEqual({ type: 'collection', options: '{}' });
  });
});
