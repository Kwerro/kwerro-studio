// SPDX-License-Identifier: GPL-3.0-or-later

import { beforeEach, describe, expect, it } from 'vitest';
import { useConnectionsUi } from '../connections/store';
import { collectionKey, isCollectionTab, useBrowseUi, type CollectionTarget } from './store';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

const target = (collection: string, connectionId = A): CollectionTarget => ({
  connectionId,
  database: 'shop',
  collection,
  type: 'collection',
});

const collectionTabs = () => useBrowseUi.getState().tabs.filter(isCollectionTab);
const tabNames = () =>
  useBrowseUi.getState().tabs.map((tab) => (isCollectionTab(tab) ? tab.collection : tab.database));
const active = () => useBrowseUi.getState().activeTabId;

beforeEach(() => {
  useBrowseUi.setState({ expanded: {}, tabs: [], activeTabId: null });
  useConnectionsUi.setState({ selectedId: null });
});

describe('collection tabs', () => {
  it('opens a tab once and activates it again when reopened', () => {
    const { openTab } = useBrowseUi.getState();
    openTab(target('orders'));
    openTab(target('users'));
    openTab(target('orders'));
    expect(tabNames()).toEqual(['orders', 'users']);
    expect(active()).toBe(collectionKey(A, 'shop', 'orders'));
  });

  it('activates the neighbour of a closed active tab', () => {
    const { openTab, activateTab, closeTab } = useBrowseUi.getState();
    for (const name of ['a', 'b', 'c']) openTab(target(name));
    activateTab(collectionKey(A, 'shop', 'b'));
    closeTab(collectionKey(A, 'shop', 'b'));
    expect(active()).toBe(collectionKey(A, 'shop', 'c'));
    closeTab(collectionKey(A, 'shop', 'c'));
    expect(active()).toBe(collectionKey(A, 'shop', 'a'));
    closeTab(collectionKey(A, 'shop', 'a'));
    expect(active()).toBeNull();
  });

  it('keeps the active tab when another one closes', () => {
    const { openTab, closeTab } = useBrowseUi.getState();
    openTab(target('a'));
    openTab(target('b'));
    closeTab(collectionKey(A, 'shop', 'a'));
    expect(active()).toBe(collectionKey(A, 'shop', 'b'));
  });

  it('closes every tab of a deleted connection', () => {
    const { openTab, closeConnectionTabs } = useBrowseUi.getState();
    openTab(target('kept', B));
    openTab(target('gone', A));
    closeConnectionTabs(A);
    expect(tabNames()).toEqual(['kept']);
    expect(active()).toBeNull();
  });

  it('switches between a tab and the selected connection', () => {
    useConnectionsUi.getState().select(A);
    useBrowseUi.getState().openTab(target('orders'));
    expect(useConnectionsUi.getState().selectedId).toBeNull();
    useConnectionsUi.getState().select(B);
    expect(active()).toBeNull();
    expect(tabNames()).toEqual(['orders']);
  });
});

describe('tree expansion', () => {
  it('adds and removes expanded keys', () => {
    const { setExpanded } = useBrowseUi.getState();
    setExpanded('x', true);
    setExpanded('x', true);
    expect(useBrowseUi.getState().expanded).toEqual({ x: true });
    setExpanded('x', false);
    expect(useBrowseUi.getState().expanded).toEqual({});
  });
});

describe('query editor mode when opening', () => {
  const tab = (name: string) => collectionTabs().find((open) => open.collection === name);

  it('opens in Fields mode, or in Script mode from the context menu', () => {
    const { openTab } = useBrowseUi.getState();
    openTab(target('orders'));
    openTab(target('first names'), { mode: 'script' });
    expect(tab('orders')).toMatchObject({ editorMode: 'fields', script: '' });
    expect(tab('first names')).toMatchObject({
      editorMode: 'script',
      script: 'db.getCollection("first names").find({})',
    });
  });

  it('switches an open tab to Script mode, writing its typed query as a script', () => {
    const { openTab, updateTab } = useBrowseUi.getState();
    openTab(target('orders'));
    const id = collectionKey(A, 'shop', 'orders');
    updateTab(id, (open) => ({ draft: { ...open.draft, filter: '{ total: { $gt: 5 } }' } }));
    openTab(target('orders'), { mode: 'script' });
    expect(tab('orders')).toMatchObject({
      editorMode: 'script',
      script: 'db.orders.find({ total: { $gt: 5 } })',
    });
    expect(tabNames()).toEqual(['orders']);
  });

  it('leaves the mode alone when a tab is opened again by a click', () => {
    const { openTab } = useBrowseUi.getState();
    openTab(target('orders'), { mode: 'script' });
    openTab(target('orders'));
    expect(tab('orders')?.editorMode).toBe('script');
  });
});

describe('shell tabs', () => {
  it('opens a new tab for each shell, beside collection tabs, and shows it', () => {
    const { openTab, openShellTab } = useBrowseUi.getState();
    openTab(target('orders'));
    const first = openShellTab({ connectionId: A, database: 'shop' });
    const second = openShellTab({ connectionId: A, database: 'shop' });
    expect(first).not.toBe(second);
    expect(useBrowseUi.getState().tabs.map((tab) => tab.kind)).toEqual([
      'collection',
      'shell',
      'shell',
    ]);
    expect(active()).toBe(second);
  });

  it('closes with its connection’s tabs, and is left alone by collection updates', () => {
    const { openShellTab, updateTab, closeConnectionTabs } = useBrowseUi.getState();
    const id = openShellTab({ connectionId: A, database: 'shop' });
    updateTab(id, () => ({ script: 'x' }));
    expect(useBrowseUi.getState().tabs[0]).toEqual({
      kind: 'shell',
      id,
      connectionId: A,
      database: 'shop',
    });
    closeConnectionTabs(A);
    expect(useBrowseUi.getState().tabs).toEqual([]);
  });
});
