// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { SessionSnapshotSchema, type SessionSnapshot } from '@burrowly/shared';
import { newStage } from '../aggregate/pipeline-state';
import {
  collectionKey,
  initialQuery,
  serverTabId,
  type CollectionTab,
  type OpenTab,
} from '../browse/store';
import { restoreTabs, snapshotOf } from './session-snapshot';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const collection = (name: string, change: Partial<CollectionTab> = {}): CollectionTab => ({
  ...initialQuery,
  kind: 'collection',
  id: collectionKey(A, 'shop', name),
  connectionId: A,
  database: 'shop',
  collection: name,
  type: 'collection',
  ...change,
});

describe('snapshotOf', () => {
  it('keeps what was typed and chosen, never results or pages', () => {
    const tab = collection('orders', {
      editorMode: 'script',
      script: 'db.orders.find({ status: "A" })\ndb.orders.drop()',
      draft: { filter: '{ a: 1 }', projection: '', sort: '{ b: -1 }', skip: 5, limit: 10 },
      section: 'aggregation',
      view: 'table',
      pageSize: 100,
      optionsOpen: true,
      runId: 7,
      skip: 200,
      previousSkips: [0, 100],
      applied: { filter: '{ a: 1 }', projection: '', skip: 0, limit: 0 },
      results: [
        {
          collection: 'orders',
          type: 'collection',
          label: 'orders.find()',
          text: 'db.orders.find()',
          run: 'find',
          applied: { filter: '', projection: '', skip: 0, limit: 0 },
          sort: [],
          skip: 0,
          previousSkips: [],
          record: { mode: 'script', script: 'db.orders.find()' } as never,
        },
      ],
      pipeline: {
        mode: 'builder',
        stages: [newStage('$match'), { ...newStage('$limit'), enabled: false }],
        raw: '[]',
        sampleInput: true,
        run: { pipeline: '[]', id: 3, skip: 0, previousSkips: [], record: '[]' },
        pageSize: 50,
      },
    });
    const snapshot = snapshotOf([tab], tab.id, {});
    expect(SessionSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(snapshot.tabs[0]).toEqual({
      kind: 'collection',
      connectionId: A,
      database: 'shop',
      collection: 'orders',
      type: 'collection',
      editorMode: 'script',
      draft: tab.draft,
      script: tab.script,
      optionsOpen: true,
      section: 'aggregation',
      view: 'table',
      jsonMode: 'relaxed',
      pageSize: 100,
      pipeline: {
        mode: 'builder',
        stages: [
          { operator: '$match', body: '{  }', enabled: true },
          { operator: '$limit', body: '10', enabled: false },
        ],
        raw: '[]',
        sampleInput: true,
      },
    });
    expect(JSON.stringify(snapshot)).not.toMatch(/runId|results|previousSkips|"run"/);
  });

  it('keeps each shell’s input and each server tab, and which tab is shown', () => {
    const tabs: OpenTab[] = [
      collection('orders'),
      { kind: 'shell', id: 'shell:x', connectionId: B, database: 'test' },
      { kind: 'server', id: serverTabId(B), connectionId: B, section: 'users', database: 'admin' },
    ];
    expect(snapshotOf(tabs, 'shell:x', { 'shell:x': 'db.stats()' })).toEqual({
      tabs: [
        expect.objectContaining({ kind: 'collection' }),
        { kind: 'shell', connectionId: B, database: 'test', draft: 'db.stats()' },
        { kind: 'server', connectionId: B, section: 'users', database: 'admin' },
      ],
      activeTab: 1,
    });
    expect(snapshotOf(tabs, null, {}).activeTab).toBeNull();
  });
});

describe('restoreTabs', () => {
  it('opens what was kept again, with no result, run or open preview', () => {
    const tab = collection('orders', {
      editorMode: 'script',
      script: 'db.orders.find()',
      section: 'aggregation',
      pipeline: {
        mode: 'raw',
        stages: [newStage('$match')],
        raw: '[ { $match: {} } ]',
        sampleInput: true,
        run: null,
        pageSize: 50,
      },
    });
    const shell: OpenTab = { kind: 'shell', id: 'shell:x', connectionId: B, database: 'test' };
    const kept = snapshotOf([tab, shell], tab.id, { 'shell:x': 'show dbs' });
    const restored = restoreTabs(kept);
    const [orders, newShell] = restored.tabs;
    expect(restored.activeTabId).toBe(tab.id);
    expect(orders).toMatchObject({
      id: tab.id,
      editorMode: 'script',
      script: 'db.orders.find()',
      section: 'aggregation',
      results: [],
      runId: 0,
      applied: initialQuery.applied,
    });
    expect((orders as CollectionTab).pipeline).toMatchObject({
      mode: 'raw',
      raw: '[ { $match: {} } ]',
      run: null,
      stages: [{ operator: '$match', enabled: true, previewOpen: false }],
    });
    // A shell gets a new tab id; its input waits in the shell store.
    expect(newShell?.kind).toBe('shell');
    expect(newShell?.id).not.toBe('shell:x');
    expect(restored.shells).toEqual([
      { tabId: newShell?.id, connectionId: B, database: 'test', draft: 'show dbs' },
    ]);
    // Opening it again keeps it as it was.
    expect(snapshotOf(restored.tabs, restored.activeTabId, { [newShell!.id]: 'show dbs' })).toEqual(
      kept,
    );
  });

  it('opens a server tab named twice once, and a collection twice as a duplicate', () => {
    const orders = snapshotOf([collection('orders')], null, {}).tabs[0]!;
    const copy = { ...orders, title: 'orders (duplicate)' };
    const server = { kind: 'server', connectionId: A, section: 'status', database: null } as const;
    const snapshot: SessionSnapshot = { tabs: [orders, server, copy, server], activeTab: 2 };
    const restored = restoreTabs(snapshot);
    const key = collectionKey(A, 'shop', 'orders');
    expect(restored.tabs.map((tab) => tab.id)).toEqual([
      key,
      serverTabId(A),
      expect.stringMatching(new RegExp(`^${key.replace(/[[\]"]/g, '\\$&')}#`)),
    ]);
    expect(restored.activeTabId).toBe(restored.tabs[2]!.id);
    expect(restored.tabs[2]).toMatchObject({ kind: 'collection', title: 'orders (duplicate)' });
    expect(restored.tabs[0]).not.toHaveProperty('title');
  });

  it("keeps a duplicate's title, for collections and shells, and older files without one", () => {
    const tab = collection('orders', {
      id: `${collectionKey(A, 'shop', 'orders')}#x`,
      title: 'orders (duplicate)',
    });
    const shell: OpenTab = {
      kind: 'shell',
      id: 's1',
      connectionId: A,
      database: 'shop',
      title: 'Shell: shop (duplicate)',
    };
    const snapshot = snapshotOf([tab, shell], null, { s1: 'db.a.find()' });
    expect(SessionSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(snapshot.tabs.map((kept) => ('title' in kept ? kept.title : undefined))).toEqual([
      'orders (duplicate)',
      'Shell: shop (duplicate)',
    ]);
    const restored = restoreTabs(snapshot);
    expect(restored.tabs.map((opened) => ('title' in opened ? opened.title : undefined))).toEqual([
      'orders (duplicate)',
      'Shell: shop (duplicate)',
    ]);
    expect(snapshotOf([collection('plain')], null, {}).tabs[0]).not.toHaveProperty('title');
    expect(
      SessionSnapshotSchema.safeParse({
        tabs: [{ ...snapshot.tabs[0], title: '' }],
        activeTab: null,
      }).success,
    ).toBe(false);
  });
});
