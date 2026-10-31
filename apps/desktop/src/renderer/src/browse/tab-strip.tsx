// SPDX-License-Identifier: GPL-3.0-or-later

import { useRef, useState, type KeyboardEvent } from 'react';
import { ConfirmDialog, cn } from '@burrowly/ui';
import { colorSwatches } from '../connections/colors';
import { useConnectionList } from '../connections/queries';
import { useDrafts } from '../edit/drafts';
import { t } from '../i18n';
import { tabButtonId, tabPanelId, useBrowseUi, type CollectionTab } from './store';

/** The open collection tabs. Arrow keys move between tabs; middle-click or × closes one. */
export function TabStrip() {
  const tabs = useBrowseUi((ui) => ui.tabs);
  const activeTabId = useBrowseUi((ui) => ui.activeTabId);
  const activateTab = useBrowseUi((ui) => ui.activateTab);
  const closeTab = useBrowseUi((ui) => ui.closeTab);
  const listRef = useRef<HTMLDivElement>(null);
  const { data } = useConnectionList();
  const drafts = useDrafts((state) => state.byTab);
  /** A tab whose unsaved changes the user is asked about before it closes. */
  const [closing, setClosing] = useState<CollectionTab | null>(null);
  const close = (tab: CollectionTab) => {
    const unsaved = drafts[tab.id] ?? [];
    useDrafts.getState().remove(
      tab.id,
      unsaved.map((draft) => draft.key),
    );
    closeTab(tab.id);
  };
  const requestClose = (tab: CollectionTab) => {
    if ((drafts[tab.id] ?? []).length > 0) setClosing(tab);
    else close(tab);
  };

  if (tabs.length === 0) return null;
  const focusIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === activeTabId),
  );

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, index: number): void => {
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

  const connectionOf = (tab: CollectionTab) =>
    data?.connections.find((c) => c.profile.id === tab.connectionId)?.profile;

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={t('tabs.label')}
      className="flex shrink-0 overflow-x-auto border-b border-border bg-sidebar"
    >
      {tabs.map((tab, index) => {
        const active = tab.id === activeTabId;
        const connection = connectionOf(tab);
        return (
          <div
            key={tab.id}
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
              title={t('tabs.title', {
                connection: connection?.name ?? '',
                namespace: `${tab.database}.${tab.collection}`,
              })}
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
              <span className="truncate">{tab.collection}</span>
            </button>
            <button
              type="button"
              aria-label={t('tabs.close', { name: tab.collection })}
              onClick={() => requestClose(tab)}
              className={cn(
                'mr-1 rounded px-1 text-muted hover:bg-hover hover:text-text',
                'focus-visible:outline-2 focus-visible:outline-focus',
              )}
            >
              ×
            </button>
          </div>
        );
      })}
      <ConfirmDialog
        open={closing !== null}
        onOpenChange={(open) => !open && setClosing(null)}
        title={t('tabs.closeUnsaved.title', { name: closing?.collection ?? '' })}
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
