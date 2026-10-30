// SPDX-License-Identifier: GPL-3.0-or-later

import { beforeEach, describe, expect, it } from 'vitest';
import { useConnectionsUi } from '../connections/store';
import { collectionKey, useBrowseUi, type CollectionTarget } from './store';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

const target = (collection: string, connectionId = A): CollectionTarget => ({
  connectionId,
  database: 'shop',
  collection,
  type: 'collection',
});

const tabNames = () => useBrowseUi.getState().tabs.map((tab) => tab.collection);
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
