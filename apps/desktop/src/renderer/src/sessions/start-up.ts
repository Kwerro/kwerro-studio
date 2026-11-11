// SPDX-License-Identifier: GPL-3.0-or-later

import { adoptOpenTabs, startAutosave } from './session-state';

let begun = false;

/** At start-up: a session for the tabs about to open, saved as they change. */
export function beginSessions(): void {
  if (begun) return;
  begun = true;
  startAutosave();
  void adoptOpenTabs().catch(() => undefined);
}
