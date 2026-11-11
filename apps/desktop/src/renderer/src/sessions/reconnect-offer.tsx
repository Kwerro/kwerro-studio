// SPDX-License-Identifier: GPL-3.0-or-later

import { Button } from '@burrowly/ui';
import { useBrowseUi } from '../browse/store';
import { useConnectionList } from '../connections/queries';
import { useConnectionsUi } from '../connections/store';
import { t } from '../i18n';
import { connectAll, isConnectionOpen, useReconnectOffer } from './reconnect';

/**
 * The offer to connect a session's connections, above the tabs. It names
 * them and connects only when the user says so; it goes away once they are
 * connected or the user declines.
 */
export function ReconnectBar() {
  const offered = useReconnectOffer((state) => state.offered);
  const tabs = useBrowseUi((ui) => ui.tabs);
  const states = useConnectionsUi((ui) => ui.states);
  const connections = useConnectionList().data?.connections ?? [];
  if (!offered) return null;
  const waiting = [...new Set(tabs.map((tab) => tab.connectionId))]
    .map((id) => connections.find((connection) => connection.profile.id === id)?.profile)
    .filter((profile) => profile !== undefined)
    .filter((profile) => !isConnectionOpen(states[profile.id]?.status));
  if (waiting.length === 0) return null;
  const dismiss = () => useReconnectOffer.getState().set(false);
  return (
    <div
      role="region"
      aria-label={t('sessions.reconnect.label')}
      className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-surface px-4 py-2 text-sm"
    >
      <span className="min-w-0 flex-1">
        {t('sessions.reconnect.text', {
          names: waiting.map((profile) => profile.name).join(', '),
        })}
      </span>
      <Button
        size="sm"
        onClick={() => {
          connectAll(waiting.map((profile) => profile.id));
          dismiss();
        }}
      >
        {t('sessions.reconnect.connect')}
      </Button>
      <Button size="sm" variant="ghost" onClick={dismiss}>
        {t('sessions.reconnect.notNow')}
      </Button>
    </div>
  );
}
