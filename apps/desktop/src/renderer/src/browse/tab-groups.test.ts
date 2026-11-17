// SPDX-License-Identifier: GPL-3.0-or-later

import { beforeEach, describe, expect, it } from 'vitest';
import { useConnectionsUi } from '../connections/store';
import { useBrowseUi } from './store';
import {
  addToGroup,
  createGroup,
  editGroup,
  groupedOrder,
  pruned,
  removeFromGroup,
  setCollapsed,
  stripEntries,
  ungroup,
  useTabGroups,
} from './tab-groups';

const CONNECTION = '00000000-0000-4000-8000-000000000001';

/** Opens shell tabs named a, b, c… and returns their ids in order. */
function open(...names: string[]): string[] {
  return names.map((database) =>
    useBrowseUi.getState().openShellTab({ connectionId: CONNECTION, database }),
  );
}
const order = () =>
  useBrowseUi.getState().tabs.map((tab) => (tab.kind === 'shell' ? tab.database : tab.id));
const groupNames = () => useTabGroups.getState().groups.map((group) => group.name);

beforeEach(() => {
  useBrowseUi.setState({ expanded: {}, tabs: [], activeTabId: null });
  useConnectionsUi.setState({ selectedId: null });
  useTabGroups.setState({ groups: [], members: {} });
});

describe('groupedOrder and pruned', () => {
  it('keeps each group together where its first tab is', () => {
    const tabs = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
    expect(groupedOrder(tabs, { a: 'g', c: 'g' }).map(({ id }) => id)).toEqual([
      'a',
      'c',
      'b',
      'd',
    ]);
    expect(groupedOrder(tabs, {}).map(({ id }) => id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('forgets closed tabs, and groups with none left', () => {
    const state = {
      groups: [
        { id: 'g', name: 'G', color: 'blue' as const, collapsed: false },
        { id: 'h', name: 'H', color: 'red' as const, collapsed: false },
      ],
      members: { a: 'g', b: 'h' },
    };
    expect(pruned(state, new Set(['a']))).toEqual({
      groups: [state.groups[0]],
      members: { a: 'g' },
    });
    expect(pruned(state, new Set(['a', 'b']))).toBe(state);
  });
});

describe('tab groups', () => {
  it('makes a group, adds tabs after its last, and keeps it together', () => {
    const [a, b, , d] = open('a', 'b', 'c', 'd');
    const group = createGroup(b!, ' Work ', 'blue');
    expect(useTabGroups.getState().groups).toEqual([
      { id: group, name: 'Work', color: 'blue', collapsed: false },
    ]);
    addToGroup(d!, group);
    expect(order()).toEqual(['a', 'b', 'd', 'c']);
    addToGroup(a!, group);
    expect(order()).toEqual(['b', 'd', 'a', 'c']);
    editGroup(group, 'Ops', 'green');
    expect(useTabGroups.getState().groups[0]).toMatchObject({ name: 'Ops', color: 'green' });
  });

  it('takes a tab out past the group, and lets an empty group go', () => {
    const [a, b, c] = open('a', 'b', 'c');
    const group = createGroup(a!, 'G', 'red');
    addToGroup(b!, group);
    removeFromGroup(a!);
    expect(order()).toEqual(['b', 'a', 'c']);
    expect(groupNames()).toEqual(['G']);
    removeFromGroup(b!);
    expect(groupNames()).toEqual([]);
    // Closing the last tab of a group lets it go too.
    const other = createGroup(c!, 'H', 'grey');
    expect(useTabGroups.getState().groups.map((g) => g.id)).toEqual([other]);
    useBrowseUi.getState().closeTab(c!);
    expect(groupNames()).toEqual([]);
  });

  it('moves a tab from one group to another', () => {
    const [a, b, c] = open('a', 'b', 'c');
    const first = createGroup(a!, 'First', 'blue');
    addToGroup(b!, first);
    const second = createGroup(c!, 'Second', 'pink');
    addToGroup(a!, second);
    expect(order()).toEqual(['b', 'c', 'a']);
    expect(useTabGroups.getState().members).toEqual({ [b!]: first, [c!]: second, [a!]: second });
  });

  it('folds a group, showing a tab outside it, and opens it when one of its tabs is shown', () => {
    const [a, b, c] = open('a', 'b', 'c');
    const group = createGroup(a!, 'G', 'blue');
    addToGroup(b!, group);
    useBrowseUi.getState().activateTab(b!);
    setCollapsed(group, true);
    expect(useBrowseUi.getState().activeTabId).toBe(c);
    const state = useTabGroups.getState();
    expect(
      stripEntries(useBrowseUi.getState().tabs, state, c!).map((entry) =>
        entry.kind === 'group' ? `[${entry.group.name} ${entry.count}]` : entry.index,
      ),
    ).toEqual(['[G 2]', 2]);
    useBrowseUi.getState().activateTab(a!);
    expect(useTabGroups.getState().groups[0]!.collapsed).toBe(false);
  });

  it('ungroups, keeping the tabs where they are', () => {
    const [, b] = open('a', 'b');
    const group = createGroup(b!, 'G', 'blue');
    ungroup(group);
    expect(useTabGroups.getState()).toEqual({ groups: [], members: {} });
    expect(order()).toEqual(['a', 'b']);
  });
});
