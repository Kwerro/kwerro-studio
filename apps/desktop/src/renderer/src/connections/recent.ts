// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';
import type { StoredConnection } from '@kwerro/shared';

/**
 * The connections used last, for the home screen. Kept in the renderer's own
 * storage (under the app's data folder), not in the profiles: it is a
 * convenience of this computer, holds only ids and times, and is not exported
 * with the connections. Losing it loses nothing but the order.
 */
export interface RecentUse {
  id: string;
  /** When it last connected, in milliseconds since the epoch. */
  at: number;
}

const STORAGE_KEY = 'kwerro.recentConnections';
/** How many uses are kept; the home screen shows fewer. */
export const RECENT_KEPT = 20;
export const RECENT_SHOWN = 5;

/** The list with `id` used at `at`: first, once, and no longer than RECENT_KEPT. */
export function withUse(list: readonly RecentUse[], id: string, at: number): RecentUse[] {
  return [{ id, at }, ...list.filter((use) => use.id !== id)].slice(0, RECENT_KEPT);
}

/** The saved connections among the uses, the last used first; deleted ones are skipped. */
export function recentConnections(
  list: readonly RecentUse[],
  connections: readonly StoredConnection[],
  max = RECENT_SHOWN,
): StoredConnection[] {
  const byId = new Map(connections.map((connection) => [connection.profile.id, connection]));
  return list
    .map((use) => byId.get(use.id))
    .filter((connection): connection is StoredConnection => connection !== undefined)
    .slice(0, max);
}

/** Reads what storage holds, keeping only well-formed entries. */
export function parseUses(text: string | null): RecentUse[] {
  if (!text) return [];
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value)) return [];
    return value
      .filter(
        (entry): entry is RecentUse =>
          typeof entry === 'object' &&
          entry !== null &&
          typeof (entry as RecentUse).id === 'string' &&
          typeof (entry as RecentUse).at === 'number',
      )
      .slice(0, RECENT_KEPT);
  } catch {
    return [];
  }
}

function load(): RecentUse[] {
  try {
    return parseUses(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return [];
  }
}

function store(list: readonly RecentUse[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Storage full or unavailable: the order lasts until the app closes.
  }
}

export const useRecentConnections = create<{ uses: RecentUse[] }>(() => ({ uses: load() }));

/** Notes that a connection has just connected. */
export function noteConnected(id: string, at = Date.now()): void {
  const uses = withUse(useRecentConnections.getState().uses, id, at);
  useRecentConnections.setState({ uses });
  store(uses);
}
