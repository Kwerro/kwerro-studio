// SPDX-License-Identifier: GPL-3.0-or-later

import { dumpMetadataDocument, encodeBsonDocument, parseDumpMetadata } from '@burrowly/core';
import type { CollectionType, DumpNamespace, RestorePreviewRequest } from '@burrowly/shared';
import { describe, expect, it } from 'vitest';
import { planRestore } from './restore-plan';

const metadata = (text: string) =>
  new Uint8Array(encodeBsonDocument(dumpMetadataDocument(parseDumpMetadata(text))));

function namespace(
  collection: string,
  extra: { type?: string; text?: string; database?: string; data?: string | null } = {},
): DumpNamespace {
  const type = extra.type ?? 'collection';
  const text =
    extra.text ??
    `{"options":{},"indexes":[{"v":2,"key":{"_id":1},"name":"_id_"}],"collectionName":"${collection}","type":"${type}"}`;
  return {
    database: extra.database ?? 'shop',
    collection,
    metadata: metadata(text),
    badMetadata: false,
    data:
      extra.data !== undefined
        ? extra.data
        : type === 'view'
          ? null
          : type === 'timeseries'
            ? `system.buckets.${collection}`
            : collection,
    file: null,
    bytes: null,
  };
}

const request = (
  extra: Partial<RestorePreviewRequest> = {},
): Pick<
  RestorePreviewRequest,
  'sourceDatabase' | 'database' | 'collection' | 'replace' | 'mode'
> => ({
  sourceDatabase: null,
  database: 'target',
  collection: null,
  replace: false,
  mode: 'skip',
  ...extra,
});

const target = (collections: [string, CollectionType][] = [], sharded = false) => ({
  collections: collections.map(([name, type]) => ({ name, type })),
  sharded,
});

const plan = (
  namespaces: DumpNamespace[],
  extra: Partial<RestorePreviewRequest> = {},
  existing: [string, CollectionType][] = [],
) => planRestore(namespaces, [], request(extra), target(existing));

describe('planRestore: namespaces', () => {
  it('never plans a system database, as source or target', () => {
    const result = plan([namespace('users', { database: 'admin' }), namespace('a')]);
    expect(result.items.map(({ name }) => name)).toEqual(['a']);
    expect(result.leftOut).toEqual([{ name: 'admin.users', reason: 'systemDatabase' }]);
    expect(result.databases).toEqual(['admin', 'shop']);
    for (const database of ['admin', 'config', 'local']) {
      expect(() => plan([namespace('a')], { database })).toThrow('system database');
    }
  });

  it('leaves out system collections, but keeps the buckets of a time-series collection', () => {
    const result = plan([
      namespace('system.js'),
      namespace('system.users'),
      namespace('system.buckets.loose'),
      namespace('series', {
        type: 'timeseries',
        text: '{"options":{"timeseries":{"timeField":"t"}},"indexes":[],"type":"timeseries"}',
      }),
      namespace('system.buckets.series', { text: '{"options":{},"indexes":[]}' }),
    ]);
    expect(result.items.map(({ name }) => name)).toEqual(['series']);
    expect(result.leftOut.map(({ name, reason }) => [name, reason])).toEqual([
      ['system.js', 'systemCollection'],
      ['system.users', 'systemCollection'],
      ['system.buckets.loose', 'systemCollection'],
    ]);
    expect(result.sections).toEqual([
      { database: 'shop', collection: 'system.buckets.series', file: null },
    ]);
  });

  it('leaves out names the server would refuse, staging names and repeats', () => {
    const long = 'x'.repeat(250);
    const result = plan([
      namespace(long),
      namespace('$cmd'),
      namespace('burrowly-restore-0123abcd-1'),
      namespace('a'),
      namespace('a'),
    ]);
    expect(result.items.map(({ name }) => name)).toEqual(['a']);
    expect(result.leftOut.map(({ reason }) => reason)).toEqual([
      'badName',
      'badName',
      'badName',
      'duplicate',
    ]);
  });

  it('leaves out what it cannot read, and documents with no metadata keep no options', () => {
    const bad = { ...namespace('bad'), metadata: null, badMetadata: true };
    const bare = { ...namespace('bare'), metadata: null };
    const odd = namespace('odd', { type: 'capped-ish' });
    const result = plan([bad, bare, odd]);
    expect(result.leftOut.map(({ name, reason }) => [name, reason])).toEqual([
      ['bad', 'badMetadata'],
      ['odd', 'unknownType'],
    ]);
    expect(result.items[0]).toMatchObject({ name: 'bare', notes: ['noMetadata'] });
  });

  it('counts what it leaves out past the listed limit', () => {
    const many = Array.from({ length: 250 }, (_, index) => namespace(`system.x${String(index)}`));
    const result = plan([...many, namespace('a')]);
    expect(result.leftOut).toHaveLength(200);
    expect(result.leftOutCount).toBe(250);
  });

  it('asks for a database when there are several, and refuses one the dump lacks', () => {
    const both = [namespace('a'), namespace('b', { database: 'other' })];
    expect(() => plan(both)).toThrow('more than one database');
    expect(plan(both, { sourceDatabase: 'other' }).items.map(({ name }) => name)).toEqual(['b']);
    expect(() => plan(both, { sourceDatabase: 'none' })).toThrow('does not hold that database');
    expect(() => plan(both, { sourceDatabase: 'shop', collection: 'none' })).toThrow(
      'does not hold that collection',
    );
  });

  it('refuses a dump with nothing to restore', () => {
    expect(() => plan([namespace('system.js')])).toThrow('Nothing in this dump');
  });
});

describe('planRestore: metadata', () => {
  it('keeps listed options only, and notes what it left out', () => {
    const text =
      '{"options":{"capped":true,"size":4096,"storageEngine":{"wiredTiger":{}},"autoIndexId":false},"indexes":[],"type":"collection"}';
    const [item] = plan([namespace('c', { text })]).items;
    expect(item?.options.fields.map(([name]) => name)).toEqual(['capped', 'size']);
    expect(item?.notes).toContain('optionsLeftOut');
  });

  it('keeps a time-series and a view to their own options', () => {
    const series =
      '{"options":{"timeseries":{"timeField":"t"},"expireAfterSeconds":60,"capped":true},"indexes":[],"type":"timeseries"}';
    const view =
      '{"options":{"viewOn":"a","pipeline":[],"validator":{}},"indexes":[],"type":"view"}';
    const [s, v] = plan([
      namespace('s', { type: 'timeseries', text: series }),
      namespace('v', { type: 'view', text: view }),
    ]).items;
    expect(s?.options.fields.map(([name]) => name)).toEqual(['timeseries', 'expireAfterSeconds']);
    expect(s?.notes).toEqual(expect.arrayContaining(['ttl', 'optionsLeftOut']));
    expect(v?.options.fields.map(([name]) => name)).toEqual(['viewOn', 'pipeline']);
    expect(v).toMatchObject({ viewOn: 'a', section: null });
  });

  it('refuses a view with no source, and a time-series collection with no time field', () => {
    const result = plan([
      namespace('v', {
        type: 'view',
        text: '{"options":{"pipeline":[]},"indexes":[],"type":"view"}',
      }),
      namespace('s', {
        type: 'timeseries',
        text: '{"options":{},"indexes":[],"type":"timeseries"}',
      }),
      namespace('a'),
    ]);
    expect(result.leftOut.map(({ reason }) => reason)).toEqual(['badMetadata', 'badMetadata']);
  });

  it('keeps listed index fields only, drops _id, and quietly drops what old servers wrote', () => {
    const text = `{"options":{},"indexes":[
      {"v":2,"key":{"_id":1},"name":"_id_"},
      {"v":2,"key":{"a":1},"name":"a_1","ns":"shop.c","background":true},
      {"v":2,"key":{"b":1},"name":"b_1","unique":true,"weird":1},
      {"v":2,"name":"no_key"},
      {"v":2,"key":{"at":1},"name":"at_1","expireAfterSeconds":10}
    ],"type":"collection"}`;
    const [quiet] = plan([
      namespace('c', {
        text: '{"options":{},"indexes":[{"v":2,"key":{"a":1},"name":"a_1","ns":"x","background":true}]}',
      }),
    ]).items;
    expect(quiet?.notes).toEqual([]);
    expect(quiet?.specs[0]?.fields.map(([name]) => name)).toEqual(['v', 'key', 'name']);

    const [item] = plan([namespace('c', { text })]).items;
    expect(item?.specs.map((spec) => spec.fields.map(([name]) => name))).toEqual([
      ['v', 'key', 'name'],
      ['v', 'key', 'name', 'unique'],
      ['v', 'key', 'name', 'expireAfterSeconds'],
    ]);
    expect(item?.indexes).toBe(3);
    expect(item?.notes).toEqual(expect.arrayContaining(['indexesLeftOut', 'ttl']));
  });

  it('notes JavaScript in a validator, a view or an index filter, at any depth', () => {
    const validator =
      '{"options":{"validator":{"$and":[{"$where":"true"}]}},"indexes":[],"type":"collection"}';
    const view =
      '{"options":{"viewOn":"a","pipeline":[{"$addFields":{"x":{"$function":{}}}}]},"indexes":[],"type":"view"}';
    const index =
      '{"options":{},"indexes":[{"v":2,"key":{"a":1},"name":"a_1","partialFilterExpression":{"$where":"1"}}],"type":"collection"}';
    const plain =
      '{"options":{"validator":{"a":{"$type":"int"}}},"indexes":[],"type":"collection"}';
    const items = plan([
      namespace('a', { text: validator }),
      namespace('b', { type: 'view', text: view }),
      namespace('c', { text: index }),
      namespace('d', { text: plain }),
    ]).items;
    expect(items.map(({ notes }) => notes.includes('script'))).toEqual([true, true, true, false]);
  });
});

describe('planRestore: actions', () => {
  const dump = [
    namespace('fresh'),
    namespace('same'),
    namespace('view_now', {}),
    namespace('v', {
      type: 'view',
      text: '{"options":{"viewOn":"same"},"indexes":[],"type":"view"}',
    }),
    namespace('s', {
      type: 'timeseries',
      text: '{"options":{"timeseries":{"timeField":"t"}},"indexes":[],"type":"timeseries"}',
    }),
  ];
  const existing: [string, CollectionType][] = [
    ['same', 'collection'],
    ['view_now', 'view'],
    ['v', 'view'],
    ['s', 'timeseries'],
    ['burrowly-restore-0123abcd-0', 'collection'],
  ];

  it('adds to what exists, and keeps views and collections of another kind', () => {
    const result = plan(dump, {}, existing);
    expect(result.items.map(({ name, action, notes }) => [name, action, notes])).toEqual([
      ['fresh', 'create', []],
      ['same', 'add', []],
      ['view_now', 'keep', ['typeClash']],
      ['v', 'keep', []],
      ['s', 'add', []],
    ]);
    expect(result.sections.map(({ collection }) => collection)).toEqual([
      'fresh',
      'same',
      'system.buckets.s',
    ]);
    expect(result.sectionItems).toEqual([0, 1, 4]);
    expect(result).toMatchObject({
      needsConfirmation: false,
      leftovers: ['burrowly-restore-0123abcd-0'],
    });
  });

  it('replaces everything that exists, and says a time-series collection is dropped first', () => {
    const result = plan(dump, { replace: true }, existing);
    expect(result.items.map(({ name, action, notes }) => [name, action, notes])).toEqual([
      ['fresh', 'create', []],
      ['same', 'replace', []],
      ['view_now', 'replace', ['typeClash']],
      ['v', 'replace', []],
      ['s', 'replace', ['dropsFirst']],
    ]);
    expect(result).toMatchObject({ needsConfirmation: true, confirmationName: 'target' });
  });

  it('needs the name typed for replace and merge only when a collection is added to', () => {
    for (const mode of ['replace', 'merge'] as const) {
      expect(plan(dump, { mode }, existing).needsConfirmation).toBe(true);
      expect(plan([namespace('fresh')], { mode }, existing).needsConfirmation).toBe(false);
    }
    expect(plan(dump, { mode: 'stop' }, existing).needsConfirmation).toBe(false);
  });

  it('asks for the collection’s name when restoring one', () => {
    const result = plan(dump, { collection: 'same', replace: true }, existing);
    expect(result).toMatchObject({ confirmationName: 'same', needsConfirmation: true });
    expect(result.items).toHaveLength(1);
  });

  it('refuses to replace on a sharded cluster, and lets it add', () => {
    const namespaces = [namespace('same')];
    expect(() =>
      planRestore(namespaces, [], request({ replace: true }), target(existing, true)),
    ).toThrow('sharded cluster');
    expect(planRestore(namespaces, [], request(), target(existing, true)).items).toHaveLength(1);
  });

  it('lists what the host left out first', () => {
    const result = planRestore(
      [namespace('a')],
      [{ name: 'oplog.bson', reason: 'oplog' }],
      request(),
      target(),
    );
    expect(result.leftOut).toEqual([{ name: 'oplog.bson', reason: 'oplog' }]);
  });
});
