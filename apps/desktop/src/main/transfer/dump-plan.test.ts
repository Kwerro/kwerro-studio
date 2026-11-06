// SPDX-License-Identifier: GPL-3.0-or-later

import { parseDumpMetadata, type BsonDocument } from '@burrowly/core';
import { describe, expect, it } from 'vitest';
import { dumpMetadataEntry, planDump, readListing, type DumpListing } from './dump-plan';

const NO_OPTIONS: BsonDocument = { type: 'document', fields: [] };

const listing = (name: string, type: DumpListing['type'] = 'collection'): DumpListing => ({
  name,
  type,
  options: NO_OPTIONS,
});

describe('readListing', () => {
  const text = (value: string) => ({ type: 'string', value }) as const;

  it('reads a collection, with its uuid as hex digits', () => {
    const entry: BsonDocument = {
      type: 'document',
      fields: [
        ['name', text('orders')],
        ['type', text('collection')],
        [
          'info',
          {
            type: 'document',
            fields: [['uuid', { type: 'binary', base64: 'AAECAw==', subType: '04' }]],
          },
        ],
      ],
    };
    expect(readListing(entry)).toEqual({
      name: 'orders',
      type: 'collection',
      options: NO_OPTIONS,
      uuid: '00010203',
    });
  });

  it('leaves out a kind it does not know', () => {
    const entry: BsonDocument = {
      type: 'document',
      fields: [
        ['name', text('odd')],
        ['type', text('somethingNew')],
      ],
    };
    expect(readListing(entry)).toBeUndefined();
  });
});

describe('planDump', () => {
  const all = [
    listing('orders'),
    listing('big_orders', 'view'),
    listing('ticks', 'timeseries'),
    listing('system.buckets.ticks'),
    listing('system.js'),
    listing('system.views'),
  ];

  it('gives a database its collections, and says which system collections stay behind', () => {
    const plan = planDump(all, null);
    expect(plan.listings.map(({ name }) => name)).toEqual(['orders', 'big_orders', 'ticks']);
    expect(plan.sections).toEqual(['orders', 'system.buckets.ticks']);
    expect(plan.leftOut).toBe(2);
  });

  it('gives a view its definition and no documents', () => {
    const plan = planDump(all, 'big_orders');
    expect(plan.listings.map(({ name }) => name)).toEqual(['big_orders']);
    expect(plan.sections).toEqual([]);
    expect(plan.views).toEqual(['big_orders']);
  });

  it('takes a time-series collection’s documents from its buckets', () => {
    expect(planDump(all, 'ticks').sections).toEqual(['system.buckets.ticks']);
  });

  it('refuses a time-series collection whose documents it cannot find', () => {
    expect(() => planDump([listing('ticks', 'timeseries')], null)).toThrow('buckets');
  });

  it('refuses a collection that is gone', () => {
    expect(() => planDump(all, 'missing')).toThrow('no longer exists');
  });
});

describe('dumpMetadataEntry', () => {
  it('writes metadata the reader takes back', () => {
    const index: BsonDocument = {
      type: 'document',
      fields: [['name', { type: 'string', value: '_id_' }]],
    };
    const entry = dumpMetadataEntry({ ...listing('orders'), uuid: 'ab' }, [index]);
    expect(entry).toMatchObject({ collection: 'orders', type: 'collection' });
    expect(parseDumpMetadata(entry.text)).toMatchObject({
      collectionName: 'orders',
      type: 'collection',
      uuid: 'ab',
      indexes: [index],
    });
  });
});
