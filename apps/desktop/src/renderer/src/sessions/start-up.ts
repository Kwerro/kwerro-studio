// SPDX-License-Identifier: GPL-3.0-or-later

import type { SessionListResponse, Settings } from '@burrowly/shared';
import { useSessionDialogs } from './session-dialogs';
import { openSession, startAutosave, startNewSession } from './session-state';
import { offerReconnect } from './reconnect';

/**
 * Set once start-up has run in this window. A reload of the window (in
 * development builds only) starts a new session without asking again; the
 * tabs it had stay in their session, a pick away.
 */
const BEGUN_KEY = 'burrowly.sessions.begun';

function reloaded(): boolean {
  try {
    const before = sessionStorage.getItem(BEGUN_KEY) !== null;
    sessionStorage.setItem(BEGUN_KEY, '1');
    return before;
  } catch {
    return false;
  }
}

/** What start-up does, from the settings and the sessions kept. */
export type StartUp = { kind: 'new' } | { kind: 'picker' } | { kind: 'last'; id: string };

export function startUpChoice(
  settings: Pick<Settings, 'sessions'>,
  list: SessionListResponse,
  isReload: boolean,
): StartUp {
  const exists = (id: string | null): id is string =>
    id !== null && list.sessions.some((session) => session.id === id);
  if (isReload) return { kind: 'new' };
  if (!settings.sessions.keep || list.sessions.length === 0) return { kind: 'new' };
  switch (settings.sessions.startup) {
    case 'new':
      return { kind: 'new' };
    case 'last':
      return exists(list.lastOpenedId)
        ? { kind: 'last', id: list.lastOpenedId }
        : { kind: 'picker' };
    case 'picker':
      return { kind: 'picker' };
  }
}

let begun = false;

/**
 * At start-up: the picker, the last session or a new one, as Settings say.
 * Nothing connects here: opening the last session only offers to connect.
 */
export function beginSessions(): void {
  if (begun) return;
  begun = true;
  startAutosave();
  const isReload = reloaded();
  void (async () => {
    const [settings, list] = await Promise.all([
      window.burrowly.settings.get(),
      window.burrowly.sessions.list(),
    ]);
    const choice = startUpChoice(settings, list, isReload);
    if (choice.kind === 'picker') {
      useSessionDialogs.getState().showPicker(true);
    } else if (choice.kind === 'last') {
      await openSession(choice.id);
      offerReconnect();
    } else {
      await startNewSession();
    }
  })().catch(() => void startNewSession().catch(() => undefined));
}
