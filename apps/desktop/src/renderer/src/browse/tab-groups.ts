// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';
import { useBrowseUi, type OpenTab } from './store';

/*
 * Tab groups, as browsers have them: a named, coloured run of tabs that
 * folds away behind its chip. A group's tabs always sit together; a group
 * goes when its last tab leaves or closes. Groups last while the app runs:
 * a session does not keep them.
 */

export const groupColors = [
  'grey',
  'blue',
  'red',
  'yellow',
  'green',
  'pink',
  'purple',
  'cyan',
  'orange',
] as const;
export type GroupColor = (typeof groupColors)[number];

export interface TabGroup {
  id: string;
  /** May be empty: the chip then shows only its colour. */
  name: string;
  color: GroupColor;
  collapsed: boolean;
}

export interface TabGroupsState {
  groups: TabGroup[];
  /** Each grouped tab's group, by tab id. */
  members: Record<string, string>;
}

export const useTabGroups = create<TabGroupsState>(() => ({ groups: [], members: {} }));

/** What the strip shows, in order: a group's chip before its tabs, then each tab not folded away. */
export type StripEntry =
  | { kind: 'group'; group: TabGroup; count: number }
  | { kind: 'tab'; tab: OpenTab; index: number; group: TabGroup | undefined };

/**
 * Tabs in an order where each group's tabs sit together, where its first
 * tab is. Ungrouped tabs and the order within a group stay as they were.
 */
export function groupedOrder<T extends { id: string }>(
  tabs: readonly T[],
  members: Readonly<Record<string, string>>,
): T[] {
  const placed = new Set<string>();
  const order: T[] = [];
  for (const tab of tabs) {
    const group = members[tab.id];
    if (group === undefined) {
      order.push(tab);
    } else if (!placed.has(group)) {
      placed.add(group);
      order.push(...tabs.filter((other) => members[other.id] === group));
    }
  }
  return order;
}

/** The state without tabs that closed, and without groups that have no tab left. */
export function pruned(state: TabGroupsState, openIds: ReadonlySet<string>): TabGroupsState {
  const members = Object.fromEntries(
    Object.entries(state.members).filter(([tabId]) => openIds.has(tabId)),
  );
  const used = new Set(Object.values(members));
  const groups = state.groups.filter((group) => used.has(group.id));
  const same =
    groups.length === state.groups.length &&
    Object.keys(members).length === Object.keys(state.members).length;
  return same ? state : { groups, members };
}

/** The strip's entries: chips, and tabs not folded away (the active tab always shows). */
export function stripEntries(
  tabs: readonly OpenTab[],
  state: TabGroupsState,
  activeTabId: string | null,
): StripEntry[] {
  const entries: StripEntry[] = [];
  const shown = new Set<string>();
  tabs.forEach((tab, index) => {
    const group = state.groups.find((candidate) => candidate.id === state.members[tab.id]);
    if (group && !shown.has(group.id)) {
      shown.add(group.id);
      const count = tabs.filter((other) => state.members[other.id] === group.id).length;
      entries.push({ kind: 'group', group, count });
    }
    if (group?.collapsed && tab.id !== activeTabId) return;
    entries.push({ kind: 'tab', tab, index, group });
  });
  return entries;
}

/** Puts a tab right after the last of a group's other tabs, or leaves it if there are none. */
function afterGroup<T extends { id: string }>(
  tabs: readonly T[],
  members: Readonly<Record<string, string>>,
  tabId: string,
  groupId: string,
): T[] {
  const moved = tabs.find((tab) => tab.id === tabId);
  const rest = tabs.filter((tab) => tab.id !== tabId);
  let last = -1;
  rest.forEach((tab, index) => {
    if (members[tab.id] === groupId) last = index;
  });
  if (!moved || last === -1) return [...tabs];
  return [...rest.slice(0, last + 1), moved, ...rest.slice(last + 1)];
}

/** Writes the tab order with each group together, if it changed. */
function setOrder(tabs: OpenTab[], members: Record<string, string>): void {
  const order = groupedOrder(tabs, members);
  const current = useBrowseUi.getState().tabs;
  if (order.length === current.length && order.every((tab, index) => tab === current[index])) {
    return;
  }
  useBrowseUi.setState({ tabs: order });
}

/** Leaves a tab's group, if any: the tab moves just past the group, as a browser does. */
function leaveGroup(tabId: string): { tabs: OpenTab[]; members: Record<string, string> } {
  const { members } = useTabGroups.getState();
  const { tabs } = useBrowseUi.getState();
  const old = members[tabId];
  if (old === undefined) return { tabs, members };
  const rest = { ...members };
  delete rest[tabId];
  return { tabs: afterGroup(tabs, rest, tabId, old), members: rest };
}

/** Makes a group of one tab; returns its id. */
export function createGroup(tabId: string, name: string, color: GroupColor): string {
  const id = crypto.randomUUID();
  const { tabs, members } = leaveGroup(tabId);
  const next = { ...members, [tabId]: id };
  const groups = [
    ...useTabGroups.getState().groups,
    { id, name: name.trim(), color, collapsed: false },
  ];
  const openIds = new Set(tabs.map((tab) => tab.id));
  useTabGroups.setState(pruned({ groups, members: next }, openIds));
  setOrder(tabs, next);
  return id;
}

/** Moves a tab into a group, after its last tab, and opens the group. */
export function addToGroup(tabId: string, groupId: string): void {
  const { tabs, members } = leaveGroup(tabId);
  const next = { ...members, [tabId]: groupId };
  const groups = useTabGroups
    .getState()
    .groups.map((group) => (group.id === groupId ? { ...group, collapsed: false } : group));
  const openIds = new Set(tabs.map((tab) => tab.id));
  useTabGroups.setState(pruned({ groups, members: next }, openIds));
  setOrder(afterGroup(tabs, next, tabId, groupId), next);
}

/** Takes a tab out of its group; a group left empty goes. */
export function removeFromGroup(tabId: string): void {
  const { tabs, members } = leaveGroup(tabId);
  const openIds = new Set(tabs.map((tab) => tab.id));
  useTabGroups.setState(pruned({ groups: useTabGroups.getState().groups, members }, openIds));
  setOrder(tabs, members);
}

/** Lets a group's tabs go, keeping them where they are. */
export function ungroup(groupId: string): void {
  const { groups, members } = useTabGroups.getState();
  useTabGroups.setState({
    groups: groups.filter((group) => group.id !== groupId),
    members: Object.fromEntries(Object.entries(members).filter(([, group]) => group !== groupId)),
  });
}

export function editGroup(groupId: string, name: string, color: GroupColor): void {
  useTabGroups.setState((state) => ({
    groups: state.groups.map((group) =>
      group.id === groupId ? { ...group, name: name.trim(), color } : group,
    ),
  }));
}

/**
 * Folds a group away or opens it. Folding the group of the active tab shows
 * the nearest tab outside it instead, when there is one.
 */
export function setCollapsed(groupId: string, collapsed: boolean): void {
  useTabGroups.setState((state) => ({
    groups: state.groups.map((group) => (group.id === groupId ? { ...group, collapsed } : group)),
  }));
  if (!collapsed) return;
  const { tabs, activeTabId, activateTab } = useBrowseUi.getState();
  const { members } = useTabGroups.getState();
  if (activeTabId === null || members[activeTabId] !== groupId) return;
  const at = tabs.findIndex((tab) => tab.id === activeTabId);
  const outside = (tab: OpenTab | undefined) => tab !== undefined && members[tab.id] !== groupId;
  const after = tabs.slice(at + 1).find(outside);
  const before = tabs.slice(0, at).reverse().find(outside);
  const next = after ?? before;
  if (next) activateTab(next.id);
}

// Closed tabs leave their groups, and a tab shown from a folded group opens it.
useBrowseUi.subscribe((ui, previous) => {
  if (ui.tabs !== previous.tabs) {
    const state = useTabGroups.getState();
    const next = pruned(state, new Set(ui.tabs.map((tab) => tab.id)));
    if (next !== state) useTabGroups.setState(next);
  }
  if (ui.activeTabId !== previous.activeTabId && ui.activeTabId !== null) {
    // A tab of a folded group shown (by a click, a command or a key): its group opens.
    const { groups, members } = useTabGroups.getState();
    const groupId = members[ui.activeTabId];
    if (groups.some((group) => group.id === groupId && group.collapsed)) {
      useTabGroups.setState({
        groups: groups.map((group) =>
          group.id === groupId ? { ...group, collapsed: false } : group,
        ),
      });
    }
  }
});
