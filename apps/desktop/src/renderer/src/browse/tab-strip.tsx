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

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, index: number): void => {
    if (isContextMenuKey(event)) {
      event.preventDefault();
      openContextMenu(event.currentTarget);
      return;
    }
    const target =
      event.key === 'ArrowRight'
        ? (index + 1) % tabs.length
        : event.key === 'ArrowLeft'
          ? (index - 1 + tabs.length) % tabs.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? tabs.length - 1
              : undefined;
    const tab = target === undefined ? undefined : tabs[target];
    if (target === undefined || !tab) return;
    event.preventDefault();
    activateTab(tab.id);
    listRef.current?.querySelector<HTMLElement>(`#${tabButtonId(target)}`)?.focus();
  };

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
        {tabs.map((tab, index) => {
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
                { label: t('tabs.menu.close'), onSelect: () => requestClose(tab) },
              ]}
            >
              <div
                className={cn(
                  'group flex max-w-60 shrink-0 items-center border-r border-border',
                  active ? 'bg-surface' : 'hover:bg-hover',
                )}
              >
                <button
                  type="button"
                  role="tab"
                  id={tabButtonId(index)}
                  aria-selected={active}
                  aria-controls={active ? tabPanelId : undefined}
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
                  onKeyDown={(event) => onKeyDown(event, index)}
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
    </div>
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
