// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { SessionSummary } from '@burrowly/shared';
import { Button, Checkbox, Dialog, cn } from '@burrowly/ui';
import { useConnectionList } from '../connections/queries';
import { useConnectionsUi } from '../connections/store';
import { errorMessage } from '../error-message';
import { t } from '../i18n';
import { connectAll, isConnectionOpen } from './reconnect';
import { sessionsKey, useSessionList } from './session-queries';
import { leaveSession, useSessionDialogs } from './session-dialogs';
import { openSession, startNewSession, useSessionsUi } from './session-state';

const tabCountText = (count: number): string =>
  count === 0
    ? t('sessions.picker.noTabs')
    : count === 1
      ? t('sessions.picker.oneTab')
      : t('sessions.picker.tabs', { count: String(count) });

/**
 * The session picker: shown at start-up when sessions exist, and by "Open
 * session…". A listbox of sessions, the last used first; the selected
 * session's connections are ticked to connect on Open. Nothing connects
 * before the user presses Open.
 */
export function SessionPicker() {
  const picker = useSessionDialogs((state) => state.picker);
  const closePicker = useSessionDialogs((state) => state.closePicker);
  const dismiss = () => {
    closePicker();
    // At start-up the picker stands in for a session: closing it starts a new one.
    if (picker?.startUp) void startNewSession().catch(() => undefined);
  };
  return (
    <Dialog
      open={picker !== null}
      onOpenChange={(open) => !open && dismiss()}
      title={t('sessions.picker.title')}
      description={t('sessions.picker.description')}
      size="lg"
    >
      {picker && <PickerBody />}
    </Dialog>
  );
}

function PickerBody() {
  const queryClient = useQueryClient();
  const list = useSessionList();
  const connections = useConnectionList().data?.connections ?? [];
  const states = useConnectionsUi((ui) => ui.states);
  const current = useSessionsUi((ui) => ui.current);
  const { closePicker, rename, confirmDelete } = useSessionDialogs.getState();
  const sessions = list.data?.sessions ?? [];
  const [active, setActive] = useState(0);
  /** Connections the user unticked, for the session they were unticked in. */
  const [untickedIn, setUntickedIn] = useState<{ session: string; ids: ReadonlySet<string> }>({
    session: '',
    ids: new Set(),
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const loaded = sessions.length > 0;
  // The dialog opens before the list arrives: focus moves to the list once it is there.
  useEffect(() => {
    if (loaded) listRef.current?.focus();
  }, [loaded]);
  const index = Math.min(active, Math.max(sessions.length - 1, 0));
  const selected: SessionSummary | undefined = sessions[index];
  const optionId = (at: number) => `${listId}-option-${at}`;

  // Each session starts with all its connections ticked.
  const unticked: ReadonlySet<string> =
    untickedIn.session === selected?.id ? untickedIn.ids : new Set();
  useEffect(() => {
    document.getElementById(optionId(index))?.scrollIntoView({ block: 'nearest' });
  });

  const nameOf = (connectionId: string) =>
    connections.find((connection) => connection.profile.id === connectionId)?.profile.name;
  const sessionConnections = (selected?.connections ?? []).filter(({ connectionId }) =>
    nameOf(connectionId),
  );
  const refresh = () => void queryClient.invalidateQueries({ queryKey: sessionsKey });

  const run = (task: () => Promise<unknown>) =>
    leaveSession(() => {
      setBusy(true);
      setError(null);
      void task()
        .then(() => {
          closePicker();
          refresh();
        })
        .catch((cause: unknown) => setError(errorMessage(cause)))
        .finally(() => setBusy(false));
    });

  const open = (session: SessionSummary | undefined) => {
    if (!session || busy) return;
    const toConnect = session.connections
      .map(({ connectionId }) => connectionId)
      .filter((id) => nameOf(id) && !unticked.has(id) && !isConnectionOpen(states[id]?.status));
    run(async () => {
      await openSession(session.id);
      connectAll(toConnect);
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const moves: Record<string, number> = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      Home: 0,
      End: sessions.length - 1,
    };
    const to = moves[event.key];
    if (to !== undefined && sessions.length > 0) {
      event.preventDefault();
      setActive(Math.min(Math.max(to, 0), sessions.length - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      open(selected);
    } else if (event.key === 'F2' && selected) {
      event.preventDefault();
      rename({ id: selected.id, name: selected.name });
    } else if (event.key === 'Delete' && selected) {
      event.preventDefault();
      confirmDelete({ id: selected.id, name: selected.name });
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {list.data && list.data.unreadable > 0 && (
        <p role="status" className="rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">
          {t('sessions.picker.unreadable', { count: String(list.data.unreadable) })}
        </p>
      )}
      {list.isSuccess && sessions.length === 0 && (
        <p className="text-sm text-muted">{t('sessions.picker.empty')}</p>
      )}
      {sessions.length > 0 && (
        <div className="flex flex-col gap-1">
          <div
            ref={listRef}
            role="listbox"
            tabIndex={0}
            aria-label={t('sessions.picker.list')}
            aria-activedescendant={optionId(index)}
            aria-describedby={`${listId}-keys`}
            onKeyDown={onKeyDown}
            className="flex max-h-72 flex-col overflow-y-auto rounded-md border border-control-border p-1 focus-visible:outline-2 focus-visible:outline-focus"
          >
            {sessions.map((session, at) => (
              <div
                key={session.id}
                id={optionId(at)}
                role="option"
                aria-selected={at === index}
                onClick={() => setActive(at)}
                onDoubleClick={() => open(session)}
                className={cn(
                  'flex cursor-default flex-col rounded px-3 py-2',
                  at === index ? 'bg-hover' : '',
                )}
              >
                <span className="flex items-baseline gap-2">
                  <span className="truncate text-sm font-medium">{session.name}</span>
                  {current?.id === session.id && (
                    <span className="text-xs text-muted">{t('sessions.picker.current')}</span>
                  )}
                </span>
                <span className="text-xs text-muted">
                  {[
                    tabCountText(session.tabCount),
                    t('sessions.picker.used', {
                      at: new Date(session.openedAt).toLocaleString(),
                    }),
                    session.connections
                      .map(({ connectionId }) => nameOf(connectionId))
                      .filter(Boolean)
                      .join(', '),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
            ))}
          </div>
          <p id={`${listId}-keys`} className="text-xs text-muted">
            {t('sessions.picker.keys')}
          </p>
        </div>
      )}
      {selected && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{t('sessions.picker.connect')}</legend>
          {sessionConnections.length === 0 ? (
            <p className="text-sm text-muted">{t('sessions.picker.noConnections')}</p>
          ) : (
            sessionConnections.map(({ connectionId }) => {
              const name = nameOf(connectionId) ?? '';
              const connected = isConnectionOpen(states[connectionId]?.status);
              return (
                <Checkbox
                  key={connectionId}
                  label={connected ? t('sessions.picker.connected', { name }) : name}
                  checked={connected || !unticked.has(connectionId)}
                  disabled={connected}
                  onChange={(event) => {
                    const next = new Set(unticked);
                    if (event.target.checked) next.delete(connectionId);
                    else next.add(connectionId);
                    setUntickedIn({ session: selected.id, ids: next });
                  }}
                />
              );
            })
          )}
          <p className="text-xs text-muted">{t('sessions.picker.connectHint')}</p>
        </fieldset>
      )}
      {(error ?? list.error) && (
        <p role="alert" className="text-sm text-danger">
          {error ?? errorMessage(list.error)}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        <Button variant="secondary" disabled={busy} onClick={() => run(startNewSession)}>
          {t('sessions.picker.new')}
        </Button>
        <span className="flex-1" />
        <Button
          variant="ghost"
          disabled={!selected || busy}
          onClick={() => selected && rename({ id: selected.id, name: selected.name })}
        >
          {t('sessions.picker.rename')}
        </Button>
        <Button
          variant="ghost"
          disabled={!selected || busy}
          onClick={() => selected && confirmDelete({ id: selected.id, name: selected.name })}
        >
          {t('sessions.picker.delete')}
        </Button>
        <Button disabled={!selected || busy} onClick={() => open(selected)}>
          {t('sessions.picker.open')}
        </Button>
      </div>
    </div>
  );
}
