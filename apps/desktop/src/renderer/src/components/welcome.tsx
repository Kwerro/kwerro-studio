// SPDX-License-Identifier: GPL-3.0-or-later

import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  chordLabel,
  commandKeys,
  type SessionSummary,
  type StoredConnection,
} from '@kwerro/shared';
import { Button, cn } from '@kwerro/ui';
import { platform, runCommand } from '../commands/registry';
import { colorSwatches } from '../connections/colors';
import { useConnectionFilesUi } from '../connections/connection-files-state';
import { useConnectionList } from '../connections/queries';
import { RECENT_SHOWN, recentConnections, useRecentConnections } from '../connections/recent';
import { StatusDot } from '../connections/status-indicator';
import { useConnectionsUi } from '../connections/store';
import { errorMessage } from '../error-message';
import { t } from '../i18n';
import { connectAll, isConnectionOpen } from '../sessions/reconnect';
import { leaveSession } from '../sessions/session-dialogs';
import { sessionsKey, useSessionList } from '../sessions/session-queries';
import { openSession, useSessionsUi } from '../sessions/session-state';

/**
 * The home screen, shown while no tab is open and no connection is selected:
 * start a connection, bring connections over, get back to recent work, and help.
 */
export function Welcome() {
  const openEditor = useConnectionsUi((ui) => ui.openEditor);
  const importing = useConnectionFilesUi((ui) => ui.importing);
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8 p-8">
      <section className="flex flex-col items-start gap-3" aria-labelledby="welcome-heading">
        <h2 id="welcome-heading" className="text-2xl font-semibold">
          {t('welcome.heading')}
        </h2>
        <p className="text-muted">{t('welcome.body')}</p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => openEditor({ kind: 'new' })}>{t('welcome.new')}</Button>
          <Button
            variant="secondary"
            disabled={importing}
            onClick={() => runCommand('connection.import')}
          >
            {t('welcome.import')}
          </Button>
        </div>
        <p className="text-sm text-muted">{t('welcome.importHint')}</p>
      </section>
      <RecentConnections />
      <RecentSessions />
      <HelpLinks />
    </div>
  );
}

function HomeSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="text-sm font-semibold tracking-wide text-muted uppercase">
        {title}
      </h2>
      {children}
    </section>
  );
}

const rowList = 'flex flex-col divide-y divide-border rounded-lg border border-border bg-surface';
const row = 'flex items-center gap-3 px-4 py-2.5';

/** Where a connection points, in short: its first host, and how many more. */
function hostSummary(connection: StoredConnection): string {
  const { hosts } = connection.profile.connection;
  const [first] = hosts;
  if (!first) return '';
  const host = first.port === undefined ? first.host : `${first.host}:${first.port}`;
  return hosts.length > 1
    ? t('welcome.moreHosts', { host, count: String(hosts.length - 1) })
    : host;
}

/**
 * The connections used last, or the first saved ones before any was used.
 * Connect selects the connection too, so its page shows the progress, a
 * password prompt or an error.
 */
function RecentConnections() {
  const connections = useConnectionList().data?.connections ?? [];
  const uses = useRecentConnections((state) => state.uses);
  const states = useConnectionsUi((ui) => ui.states);
  const select = useConnectionsUi((ui) => ui.select);
  const recent = recentConnections(uses, connections);
  const shown = recent.length > 0 ? recent : connections.slice(0, RECENT_SHOWN);
  if (shown.length === 0) return null;

  const connect = (id: string) => {
    select(id);
    void window.kwerro.connections.connect({ id }).catch(() => undefined);
  };

  return (
    <HomeSection
      id="home-connections"
      title={recent.length > 0 ? t('welcome.recentConnections') : t('welcome.savedConnections')}
    >
      <ul className={rowList}>
        {shown.map((connection) => {
          const { id, name, color, folder } = connection.profile;
          const status = states[id]?.status ?? 'disconnected';
          const open = isConnectionOpen(status);
          return (
            <li key={id} className={row}>
              <span
                aria-hidden
                className={cn('size-2.5 shrink-0 rounded-full', colorSwatches[color])}
              />
              <button
                type="button"
                className="min-w-0 flex-1 text-left"
                onClick={() => select(id)}
                aria-label={t('welcome.showConnection', { name })}
              >
                <span className="block truncate text-sm font-medium">{name}</span>
                <span className="block truncate text-xs text-muted">
                  {[folder.replaceAll('/', ' / '), hostSummary(connection)]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </button>
              <StatusDot status={status} />
              {open ? (
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={t('welcome.openConnection', { name })}
                  onClick={() => select(id)}
                >
                  {t('welcome.open')}
                </Button>
              ) : (
                <Button
                  size="sm"
                  disabled={status === 'connecting'}
                  aria-label={t('welcome.connectTo', { name })}
                  onClick={() => connect(id)}
                >
                  {status === 'connecting' ? t('welcome.connecting') : t('welcome.connect')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </HomeSection>
  );
}

const tabCountText = (count: number): string =>
  count === 1 ? t('sessions.picker.oneTab') : t('sessions.picker.tabs', { count: String(count) });

/**
 * Sessions with tabs, the last used first, leaving out the one open now.
 * Open brings its tabs back and connects what they use, as the picker does
 * with every box ticked; the picker itself is one click away.
 */
function RecentSessions() {
  const queryClient = useQueryClient();
  const list = useSessionList();
  const connections = useConnectionList().data?.connections ?? [];
  const states = useConnectionsUi((ui) => ui.states);
  const current = useSessionsUi((ui) => ui.current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessions = (list.data?.sessions ?? [])
    .filter((session) => session.id !== current?.id && session.tabCount > 0)
    .slice(0, RECENT_SHOWN);
  if (sessions.length === 0) return null;

  const nameOf = (connectionId: string) =>
    connections.find((connection) => connection.profile.id === connectionId)?.profile.name;

  const open = (session: SessionSummary) =>
    leaveSession(() => {
      const toConnect = session.connections
        .map(({ connectionId }) => connectionId)
        .filter((id) => nameOf(id) && !isConnectionOpen(states[id]?.status));
      setBusy(true);
      setError(null);
      void openSession(session.id)
        .then(() => connectAll(toConnect))
        .catch((cause: unknown) => setError(errorMessage(cause)))
        .finally(() => {
          setBusy(false);
          void queryClient.invalidateQueries({ queryKey: sessionsKey });
        });
    });

  return (
    <HomeSection id="home-sessions" title={t('welcome.recentSessions')}>
      <ul className={rowList}>
        {sessions.map((session) => (
          <li key={session.id} className={row}>
            <div className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{session.name}</span>
              <span className="block truncate text-xs text-muted">
                {[
                  tabCountText(session.tabCount),
                  t('sessions.picker.used', { at: new Date(session.openedAt).toLocaleString() }),
                  session.connections
                    .map(({ connectionId }) => nameOf(connectionId))
                    .filter(Boolean)
                    .join(', '),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </div>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              aria-label={t('welcome.openSession', { name: session.name })}
              onClick={() => open(session)}
            >
              {t('welcome.open')}
            </Button>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {t('error.generic', { message: error })}
        </p>
      )}
      <div>
        <Button size="sm" variant="ghost" onClick={() => runCommand('session.open')}>
          {t('welcome.allSessions')}
        </Button>
      </div>
    </HomeSection>
  );
}

function HelpLinks() {
  const [shortcutKey] = commandKeys('help.shortcuts', platform);
  return (
    <HomeSection id="home-help" title={t('welcome.help')}>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={() => runCommand('help.shortcuts')}>
          {t('welcome.shortcuts')}
          {shortcutKey && (
            <kbd className="ml-1.5 rounded border border-control-border px-1 font-sans text-xs text-muted">
              {chordLabel(shortcutKey, platform)}
            </kbd>
          )}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => runCommand('help.reportIssue')}>
          {t('welcome.reportIssue')}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => runCommand('help.about')}>
          {t('welcome.about')}
        </Button>
      </div>
    </HomeSection>
  );
}
