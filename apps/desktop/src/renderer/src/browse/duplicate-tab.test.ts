// SPDX-License-Identifier: GPL-3.0-or-later

import { beforeEach, describe, expect, it } from 'vitest';
import { newStage } from '../aggregate/pipeline-state';
import { copyOfCollectionTab, duplicateName, duplicateTab, tabTitle } from './duplicate-tab';
import { collectionKey, initialQuery, useBrowseUi, type CollectionTab } from './store';

const A = '11111111-1111-4111-8111-111111111111';

const orders = (change: Partial<CollectionTab> = {}): CollectionTab => ({
  ...initialQuery,
  kind: 'collection',
  id: collectionKey(A, 'shop', 'orders'),
  connectionId: A,
  database: 'shop',
  collection: 'orders',
  type: 'collection',
  ...change,
});

describe('duplicateName', () => {
  it('takes the lowest free number', () => {
    expect(duplicateName('orders', new Set())).toBe('orders (duplicate)');
    expect(duplicateName('orders', new Set(['orders (duplicate)']))).toBe('orders (duplicate 2)');
    expect(duplicateName('orders', new Set(['orders (duplicate)', 'orders (duplicate 3)']))).toBe(
      'orders (duplicate 2)',
    );
  });
});

describe('copyOfCollectionTab', () => {
  it('keeps the editors and the page, never the results, with new ids', () => {
    const stage = { ...newStage('$match'), previewOpen: true };
    const tab = orders({
      draft: { filter: '{ a: 1 }', projection: '', sort: '', skip: 0, limit: 0 },
      script: 'db.orders.find()',
      view: 'table',
      pageSize: 100,
      skip: 100,
      runId: 4,
      resultSource: { collection: 'orders', type: 'collection' },
      results: [{ label: 'x' } as never],
      pipeline: { ...initialQuery.pipeline, stages: [stage] },
    });
    const copy = copyOfCollectionTab(tab, 'orders (duplicate)');
    expect(copy.id).toMatch(new RegExp(`^${tab.id.replace(/[[\]"]/g, '\\$&')}#`));
    expect(copy).toMatchObject({
      title: 'orders (duplicate)',
      draft: tab.draft,
      script: tab.script,
      view: 'table',
      pageSize: 100,
      skip: 100,
      results: [],
      runId: 0,
      resultSource: null,
    });
    expect(copy.pipeline.stages[0]).toMatchObject({ operator: '$match', previewOpen: false });
    expect(copy.pipeline.stages[0]!.id).not.toBe(stage.id);
  });
});

describe('duplicateTab', () => {
  beforeEach(() => {
    useBrowseUi.setState({
      tabs: [
        orders(),
        { kind: 'server', id: 'server', connectionId: A, section: 'status', database: null },
      ],
      activeTabId: 'server',
    });
  });

  it('opens the copy right after the original and shows it, named once per copy', () => {
    const first = duplicateTab(collectionKey(A, 'shop', 'orders'));
    const second = duplicateTab(collectionKey(A, 'shop', 'orders'));
    const { tabs, activeTabId } = useBrowseUi.getState();
    expect(tabs.map(tabTitle)).toEqual([
      'orders',
      'orders (duplicate 2)',
      'orders (duplicate)',
      'Server',
    ]);
    expect(tabs[1]!.id).toBe(second);
    expect(tabs[2]!.id).toBe(first);
    expect(activeTabId).toBe(second);
  });

  it('does not duplicate a server tab', () => {
    expect(duplicateTab('server')).toBeNull();
    expect(useBrowseUi.getState().tabs).toHaveLength(2);
  });
});
