// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { CommandId } from '@burrowly/shared';
import { ConfirmDialog, ContextMenu, cn, isContextMenuKey, openContextMenu } from '@burrowly/ui';
import { registerCommand, useCommand } from '../commands/registry';
import { colorSwatches } from '../connections/colors';
import { useConnectionList } from '../connections/queries';
import { useConnectionsUi } from '../connections/store';
import { useDrafts } from '../edit/drafts';
import { t } from '../i18n';
import { DEFAULT_SHELL_DATABASE, openShell } from '../shell/shell-store';
import { canDuplicate, duplicateTab, tabTitle } from './duplicate-tab';
import { groupColorClasses } from './tab-group-colors';
import { TabGroupDialog } from './tab-group-dialog';
import {
  addToGroup,
  createGroup,
  editGroup,
  removeFromGroup,
  setCollapsed,
  stripEntries,
  ungroup,
  useTabGroups,
  type TabGroup,
} from './tab-groups';
import { tabButtonId, tabPanelId, useBrowseUi, type OpenTab } from './store';

/** A tab's label in the strip, and its name as a sentence uses it. */
const tabLabel = tabTitle;
const tabName = tabTitle;

/**
 * The open tabs: collections and shells. Arrow keys move between tabs;
 * middle-click or × closes one. The button at the end opens a shell on the
 * active tab's database.
 */
export function TabStrip() {
  const tabs = useBrowseUi((ui) => ui.tabs);
  const activeTabId = useBrowseUi((ui) => ui.activeTabId);
  const activateTab = useBrowseUi((ui) => ui.activateTab);
  const closeTab = useBrowseUi((ui) => ui.closeTab);
  const listRef = useRef<HTMLDivElement>(null);
  const { data } = useConnectionList();
  const drafts = useDrafts((state) => state.byTab);
  const states = useConnectionsUi((ui) => ui.states);
  /** A tab whose unsaved changes the user is asked about before it closes. */
  const [closing, setClosing] = useState<OpenTab | null>(null);
  const groupState = useTabGroups();
  /** A group being made from a tab, or one being renamed or recoloured. */
  const [grouping, setGrouping] = useState<{ tabId: string } | { group: TabGroup } | null>(null);
  const close = (tab: OpenTab) => {
    const unsaved = drafts[tab.id] ?? [];
    useDrafts.getState().remove(
      tab.id,
      unsaved.map((draft) => draft.key),
    );
    closeTab(tab.id);
  };
  const requestClose = (tab: OpenTab) => {
    if ((drafts[tab.id] ?? []).length > 0) setClosing(tab);
    else close(tab);
  };
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  useCommand('tab.close', () => activeTab && requestClose(activeTab), activeTab !== undefined);
  useCommand(
    'tab.duplicate',
    () => activeTab && duplicateTab(activeTab.id),
    activeTab !== undefined && canDuplicate(activeTab),
  );
  useEffect(() => {
    const undo = TAB_MOVES.map(([id, target]) =>
      registerCommand(id, {
        run: () => showTab(target),
        enabled: () => useBrowseUi.getState().tabs.length > 0,
      }),
    );
    return () => undo.forEach((take) => take());
  }, []);

  if (tabs.length === 0) return null;
  const focusIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === activeTabId),
  );

  /**
   * Arrow keys, Home and End move along what the strip shows: group chips and
   * tabs. Reaching a tab shows it; a chip only takes focus (Enter folds it).
   */
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (isContextMenuKey(event)) {
      event.preventDefault();
      openContextMenu(event.currentTarget);
      return;
    }
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
    const at = items.indexOf(event.currentTarget);
    const count = items.length;
    const target =
      event.key === 'ArrowRight'
        ? (at + 1) % count
        : event.key === 'ArrowLeft'
          ? (at - 1 + count) % count
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? count - 1
              : undefined;
    const element = target === undefined ? undefined : items[target];
    if (!element) return;
    event.preventDefault();
    const tabId = element.dataset['tabId'];
    if (tabId !== undefined) activateTab(tabId);
    element.focus();
  };
  const entries = stripEntries(tabs, groupState, activeTabId);

  const connectionOf = (tab: OpenTab) =>
    data?.connections.find((c) => c.profile.id === tab.connectionId)?.profile;

  return (
    <div data-area="tabs" className="flex shrink-0 border-b border-border bg-sidebar">
      <div
        ref={listRef}
        role="tablist"
        aria-label={t('tabs.label')}
        className="flex min-w-0 overflow-x-auto"
      >
        {entries.map((entry) => {
          if (entry.kind === 'group') {
            return (
              <GroupChip
                key={`group:${entry.group.id}`}
                group={entry.group}
                count={entry.count}
                onKeyDown={onKeyDown}
                onEdit={() => setGrouping({ group: entry.group })}
              />
            );
          }
          const { tab, index, group } = entry;
          const active = tab.id === activeTabId;
          const connection = connectionOf(tab);
          const database = shellDatabase(tab);
          const connected = isConnected(states[tab.connectionId]?.status);
          return (
            <ContextMenu
              key={tab.id}
              items={[
                {
                  label: t('tabs.menu.duplicate'),
                  onSelect: () => duplicateTab(tab.id),
                  disabled: !canDuplicate(tab),
                  ...(!canDuplicate(tab) && { hint: t('tabs.menu.duplicateOff') }),
                },
                {
                  label: t('tabs.menu.openShell', { database }),
                  onSelect: () => openShell({ connectionId: tab.connectionId, database }),
                  disabled: !connected,
                  ...(!connected && { hint: t('shell.connectFirst') }),
                },
                {
                  label: t('tabs.menu.newGroup'),
                  onSelect: () => setGrouping({ tabId: tab.id }),
                  separator: true,
                },
                ...groupState.groups
                  .filter((other) => other.id !== group?.id)
                  .map((other) => ({
                    label: t('tabs.menu.addToGroup', { name: groupName(other) }),
                    onSelect: () => addToGroup(tab.id, other.id),
                  })),
                ...(group
                  ? [
                      {
                        label: t('tabs.menu.removeFromGroup'),
                        onSelect: () => removeFromGroup(tab.id),
                      },
                    ]
                  : []),
                {
                  label: t('tabs.menu.close'),
                  onSelect: () => requestClose(tab),
                  separator: true,
                },
              ]}
            >
              <div
                className={cn(
                  'group relative flex max-w-60 shrink-0 items-center border-r border-border',
                  active ? 'bg-surface' : 'hover:bg-hover',
                )}
              >
                {group && (
                  <>
                    <span
                      aria-hidden
                      className={cn(
                        'absolute inset-x-0 bottom-0 h-0.5',
                        groupColorClasses[group.color].line,
                      )}
                    />
                    <span id={`${tabButtonId(index)}-group`} className="sr-only">
                      {t('tabs.group.inGroup', { name: groupName(group) })}
                    </span>
                  </>
                )}
                <button
                  type="button"
                  role="tab"
                  id={tabButtonId(index)}
                  aria-selected={active}
                  aria-controls={active ? tabPanelId : undefined}
                  aria-describedby={group ? `${tabButtonId(index)}-group` : undefined}
                  data-tab-id={tab.id}
                  tabIndex={index === focusIndex ? 0 : -1}
                  title={
                    tab.kind === 'shell'
                      ? t('tabs.shellTitle', {
                          connection: connection?.name ?? '',
                          database: tab.database,
                        })
                      : tab.kind === 'server'
                        ? t('tabs.serverTitle', { connection: connection?.name ?? '' })
                        : tab.kind === 'compare'
                          ? t('tabs.compareTitle', { left: tab.left, right: tab.right })
                          : t('tabs.title', {
                              connection: connection?.name ?? '',
                              namespace: `${tab.database}.${tab.collection}`,
                            })
                  }
                  onClick={() => activateTab(tab.id)}
                  onAuxClick={(event) => {
                    if (event.button === 1) requestClose(tab);
                  }}
                  onKeyDown={onKeyDown}
                  className={cn(
                    'flex min-w-0 items-center gap-2 py-2 pr-1 pl-3 text-sm',
                    'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
                    active ? 'font-semibold text-text' : 'text-muted',
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      'size-2 shrink-0 rounded-sm',
                      colorSwatches[connection?.color ?? 'none'],
                    )}
                  />
                  <span className="truncate">{tabLabel(tab)}</span>
                </button>
                <button
                  type="button"
                  aria-label={t('tabs.close', { name: tabLabel(tab) })}
                  onClick={() => requestClose(tab)}
                  className={cn(
                    'mr-1 rounded px-1 text-muted hover:bg-hover hover:text-text',
                    'focus-visible:outline-2 focus-visible:outline-focus',
                  )}
                >
                  ×
                </button>
              </div>
            </ContextMenu>
          );
        })}
      </div>
      {activeTab && <OpenShellButton tab={activeTab} />}
      <ConfirmDialog
        open={closing !== null}
        onOpenChange={(open) => !open && setClosing(null)}
        title={t('tabs.closeUnsaved.title', { name: closing ? tabName(closing) : '' })}
        description={t('tabs.closeUnsaved.description')}
        confirmLabel={t('tabs.closeUnsaved.confirm')}
        cancelLabel={t('edit.document.cancel')}
        onConfirm={() => {
          if (closing) close(closing);
          setClosing(null);
        }}
        destructive
      />
      {grouping && (
        <TabGroupDialog
          {...('group' in grouping && {
            initial: { name: grouping.group.name, color: grouping.group.color },
          })}
          onSave={(name, color) => {
            if ('group' in grouping) editGroup(grouping.group.id, name, color);
            else createGroup(grouping.tabId, name, color);
          }}
          onClose={() => setGrouping(null)}
        />
      )}
    </div>
  );
}

const groupName = (group: TabGroup): string => group.name || t('tabs.group.unnamed');

/**
 * A group's chip, before its tabs: a click folds the group away or opens it.
 * In the strip's arrow-key order as a tab of its own, never selected, with
 * whether its group is open; its menu folds, edits or ungroups.
 */
function GroupChip({
  group,
  count,
  onKeyDown,
  onEdit,
}: {
  group: TabGroup;
  count: number;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  onEdit: () => void;
}) {
  const toggle = () => setCollapsed(group.id, !group.collapsed);
  return (
    <ContextMenu
      items={[
        {
          label: t(group.collapsed ? 'tabs.group.expand' : 'tabs.group.collapse'),
          onSelect: toggle,
        },
        { label: t('tabs.group.edit'), onSelect: onEdit },
        { label: t('tabs.group.ungroup'), onSelect: () => ungroup(group.id) },
      ]}
    >
      <div className="flex shrink-0 items-center border-r border-border px-1.5">
        <button
          type="button"
          role="tab"
          aria-selected={false}
          aria-expanded={!group.collapsed}
          aria-label={t('tabs.group.label', { name: groupName(group), count: String(count) })}
          tabIndex={-1}
          onClick={toggle}
          onKeyDown={onKeyDown}
          className={cn(
            'flex h-6 min-w-6 items-center justify-center rounded-md px-2 text-xs font-semibold',
            'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus',
            groupColorClasses[group.color].chip,
          )}
        >
          {group.name ? (
            <span className="max-w-32 truncate">{group.name}</span>
          ) : (
            <span aria-hidden className="size-2 rounded-full bg-current" />
          )}
        </button>
      </div>
    </ContextMenu>
  );
}

/** Which tab a command shows: the next or previous one, or the nth (the last for 9). */
type TabTarget = 'next' | 'previous' | number;

const TAB_MOVES: Array<[CommandId, TabTarget]> = [
  ['tab.next', 'next'],
  ['tab.previous', 'previous'],
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n): [CommandId, TabTarget] => [
    `tab.go${n}`,
    n === 9 ? -1 : n - 1,
  ]),
];

/** Shows a tab from the keyboard and puts focus on it in the strip. */
function showTab(target: TabTarget): void {
  const { tabs, activeTabId, activateTab } = useBrowseUi.getState();
  const current = tabs.findIndex((tab) => tab.id === activeTabId);
  const index =
    target === 'next'
      ? (current + 1) % tabs.length
      : target === 'previous'
        ? (current - 1 + tabs.length) % tabs.length
        : target < 0
          ? tabs.length - 1
          : target;
  const tab = tabs[index];
  if (!tab) return;
  activateTab(tab.id);
  requestAnimationFrame(() => document.getElementById(tabButtonId(index))?.focus());
}

/** The database a shell opened from a tab uses: a server tab's, or the shell's default. */
function shellDatabase(tab: OpenTab): string {
  return tab.kind === 'server' ? (tab.database ?? DEFAULT_SHELL_DATABASE) : tab.database;
}

const isConnected = (status: string | undefined): boolean =>
  status === 'connected' || status === 'reconnecting';

/** Opens a shell on the database of a tab, while its connection is connected. */
function OpenShellButton({ tab }: { tab: OpenTab }) {
  const status = useConnectionsUi((ui) => ui.states[tab.connectionId]?.status);
  const database = shellDatabase(tab);
  const connected = isConnected(status);
  return (
    <button
      type="button"
      aria-label={t('tabs.openShell', { database })}
      title={connected ? t('tabs.openShell', { database }) : t('shell.connectFirst')}
      disabled={!connected}
      onClick={() => openShell({ connectionId: tab.connectionId, database })}
      className={cn(
        'shrink-0 px-3 font-mono text-xs text-muted hover:bg-hover hover:text-text',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
        'disabled:opacity-50 disabled:hover:bg-transparent',
      )}
    >
      {'>_ +'}
    </button>
  );
}
