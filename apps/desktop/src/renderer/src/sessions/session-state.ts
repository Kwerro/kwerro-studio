// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';
import type { SessionSnapshot } from '@kwerro/shared';
import { useBrowseUi } from '../browse/store';
import { useTabGroups } from '../browse/tab-groups';
import { errorMessage } from '../error-message';
import { restoreShells, useShells } from '../shell/shell-store';
import { restoreTabs, snapshotOf, type ShellDrafts } from './session-snapshot';

/** Saving waits this long after the last change… */
export const SAVE_DELAY_MS = 1000;
/** …but no longer than this after the first change not yet saved. */
export const SAVE_MAX_WAIT_MS = 5000;

export interface CurrentSession {
  id: string;
  name: string;
}

interface SessionsUi {
  /** The session the open tabs belong to; null until one is started or opened. */
  current: CurrentSession | null;
  /** Why the last save failed; null once a save works again. */
  saveError: string | null;
}

export const useSessionsUi = create<SessionsUi>()(() => ({ current: null, saveError: null }));

const shellDrafts = (): ShellDrafts =>
  Object.fromEntries(
    Object.entries(useShells.getState().sessions).map(([tabId, shell]) => [tabId, shell.draft]),
  );

/** The open tabs, with their groups, as the current session keeps them. */
export function currentSnapshot(): SessionSnapshot {
  const { tabs, activeTabId } = useBrowseUi.getState();
  return snapshotOf(tabs, activeTabId, shellDrafts(), useTabGroups.getState());
}

/** The last snapshot written (or opened) for the current session, as JSON. */
let lastSaved: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let firstChangeAt: number | undefined;
/** Saves run one after another, so an older snapshot never lands after a newer one. */
let queue: Promise<void> = Promise.resolve();

function clearTimer(): void {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  firstChangeAt = undefined;
}

/** Saves the open tabs now, if they changed since the last save. */
export function flushSave(): Promise<void> {
  clearTimer();
  const current = useSessionsUi.getState().current;
  if (!current) return queue;
  const snapshot = currentSnapshot();
  const json = JSON.stringify(snapshot);
  if (json === lastSaved) return queue;
  lastSaved = json;
  queue = queue.then(async () => {
    try {
      await window.kwerro.sessions.save({ id: current.id, snapshot });
      if (useSessionsUi.getState().saveError) useSessionsUi.setState({ saveError: null });
    } catch (error: unknown) {
      // Saved again on the next change, which may well fit (closing a tab, say).
      if (lastSaved === json) lastSaved = null;
      useSessionsUi.setState({ saveError: errorMessage(error) });
    }
  });
  return queue;
}

/** Called on every change: saves once changes pause, or after the longest wait. */
export function scheduleSave(now = Date.now()): void {
  if (!useSessionsUi.getState().current) return;
  firstChangeAt ??= now;
  if (timer !== undefined) clearTimeout(timer);
  const wait = Math.min(SAVE_DELAY_MS, Math.max(0, firstChangeAt + SAVE_MAX_WAIT_MS - now));
  timer = setTimeout(() => void flushSave(), wait);
}

/** Shows a session's tabs, as they were kept, in place of those open. */
function show(id: string, name: string, snapshot: SessionSnapshot): void {
  clearTimer();
  // Set first, so the changes below are not saved into the session left.
  useSessionsUi.setState({ current: { id, name }, saveError: null });
  const restored = restoreTabs(snapshot);
  useBrowseUi.getState().replaceTabs(restored.tabs, restored.activeTabId);
  // After the tabs: replacing them let the groups of the tabs closed go.
  useTabGroups.setState(restored.tabGroups);
  if (restored.shells.length > 0) restoreShells(restored.shells);
  lastSaved = JSON.stringify(currentSnapshot());
  clearTimer();
}

/** Starts a new, empty session (`Unnamed-N`), after saving the one open. */
export async function startNewSession(): Promise<CurrentSession> {
  await flushSave();
  const { id, name } = await window.kwerro.sessions.create();
  show(id, name, { tabs: [], activeTab: null });
  return { id, name };
}

/** Opens a kept session in place of the one open, after saving it. Nothing is run. */
export async function openSession(id: string): Promise<CurrentSession> {
  await flushSave();
  const { session } = await window.kwerro.sessions.open({ id });
  show(session.id, session.name, session.snapshot);
  return { id: session.id, name: session.name };
}

/** Starts the current session with the tabs open now (none, at start-up). */
export async function adoptOpenTabs(): Promise<CurrentSession> {
  const { id, name } = await window.kwerro.sessions.create();
  useSessionsUi.setState({ current: { id, name }, saveError: null });
  lastSaved = null;
  await flushSave();
  return { id, name };
}

export async function renameSession(id: string, name: string): Promise<string> {
  const renamed = await window.kwerro.sessions.rename({ id, name });
  const current = useSessionsUi.getState().current;
  if (current?.id === id) useSessionsUi.setState({ current: { id, name: renamed.name } });
  return renamed.name;
}

/** Deletes a session; deleting the one open starts a new, empty one. */
export async function deleteSession(id: string): Promise<void> {
  const open = useSessionsUi.getState().current?.id === id;
  if (open) {
    clearTimer();
    useSessionsUi.setState({ current: null });
  }
  await window.kwerro.sessions.delete({ id });
  if (open) await startNewSession();
}

let autosaving = false;

/** Saves the open tabs as they change, and right away when the window loses focus or closes. */
export function startAutosave(): void {
  if (autosaving) return;
  autosaving = true;
  useBrowseUi.subscribe((ui, previous) => {
    if (ui.tabs !== previous.tabs || ui.activeTabId !== previous.activeTabId) scheduleSave();
  });
  useShells.subscribe((shells, previous) => {
    if (shells.sessions !== previous.sessions) scheduleSave();
  });
  useTabGroups.subscribe((groups, previous) => {
    if (groups.groups !== previous.groups || groups.members !== previous.members) scheduleSave();
  });
  window.addEventListener('blur', () => void flushSave());
  window.addEventListener('pagehide', () => void flushSave());
}

/** For tests: forgets what was saved and any save waiting. */
export function resetAutosaveForTests(): void {
  clearTimer();
  lastSaved = null;
  queue = Promise.resolve();
  useSessionsUi.setState({ current: null, saveError: null });
}
