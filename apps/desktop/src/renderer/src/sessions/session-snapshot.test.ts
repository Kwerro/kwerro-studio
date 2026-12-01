// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { SessionSnapshotSchema, type SessionSnapshot } from '@kwerro/shared';
import { newStage } from '../aggregate/pipeline-state';
import {
  collectionKey,
  initialQuery,
  serverTabId,
  type CollectionTab,
  type OpenTab,
} from '../browse/store';
import type { TabGroupsState } from '../browse/tab-groups';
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

  it('keeps tab groups by index and opens them again with their tabs together', () => {
    const shell: OpenTab = { kind: 'shell', id: 's1', connectionId: B, database: 'shop' };
    const tabs = [collection('a'), shell, collection('b'), collection('c')];
    const ids = tabs.map((tab) => tab.id);
    const groups: TabGroupsState = {
      groups: [
        { id: 'g1', name: 'Reports', color: 'blue', collapsed: true },
        { id: 'g2', name: '', color: 'red', collapsed: false },
        { id: 'unused', name: 'gone', color: 'green', collapsed: false },
      ],
      members: { [ids[0]!]: 'g2', [ids[1]!]: 'g1', [ids[3]!]: 'g2' },
    };
    const snapshot = snapshotOf(tabs, ids[2]!, { s1: '' }, groups);
    expect(SessionSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    // In the order their tabs come; a group with no tab is not kept.
    expect(snapshot.groups).toEqual([
      { name: '', color: 'red', collapsed: false },
      { name: 'Reports', color: 'blue', collapsed: true },
    ]);
    expect(snapshot.tabs.map((tab) => tab.group)).toEqual([0, 1, undefined, 0]);
    expect(snapshot.tabs[2]).not.toHaveProperty('group');

    const restored = restoreTabs(snapshot);
    const names = restored.tabs.map((tab) =>
      tab.kind === 'collection' ? tab.collection : 'shell',
    );
    // A group's tabs sit together, where its first tab is.
    expect(names).toEqual(['a', 'c', 'shell', 'b']);
    expect(restored.tabs.every((tab) => !('group' in tab))).toBe(true);
    const { groups: opened, members } = restored.tabGroups;
    expect(opened.map(({ name, color, collapsed }) => ({ name, color, collapsed }))).toEqual(
      snapshot.groups,
    );
    const groupOf = (index: number) =>
      opened.find((group) => group.id === members[restored.tabs[index]!.id])?.name;
    expect([0, 1, 2, 3].map(groupOf)).toEqual(['', '', 'Reports', undefined]);
    // Saved again, it is the same.
    const again = snapshotOf(
      restored.tabs,
      restored.activeTabId,
      { [restored.tabs[2]!.id]: '' },
      restored.tabGroups,
    );
    expect(again.groups).toEqual(snapshot.groups);
  });

  it('reads files without groups, and refuses a tab naming a group that is not there', () => {
    const tab = snapshotOf([collection('a')], null, {}).tabs[0]!;
    expect(snapshotOf([collection('a')], null, {})).not.toHaveProperty('groups');
    expect(restoreTabs({ tabs: [tab], activeTab: null }).tabGroups).toEqual({
      groups: [],
      members: {},
    });
    expect(
      SessionSnapshotSchema.safeParse({ tabs: [{ ...tab, group: 0 }], activeTab: null }).success,
    ).toBe(false);
    expect(
      SessionSnapshotSchema.safeParse({
        tabs: [{ ...tab, group: 0 }],
        activeTab: null,
        groups: [{ name: 'x', color: 'mauve', collapsed: false }],
      }).success,
    ).toBe(false);
  });
});
