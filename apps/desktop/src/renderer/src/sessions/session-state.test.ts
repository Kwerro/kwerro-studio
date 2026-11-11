// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, SessionSnapshot } from '@burrowly/shared';

const api = {
  create: vi.fn(),
  open: vi.fn(),
  save: vi.fn(),
  rename: vi.fn(),
  delete: vi.fn(),
  list: vi.fn(),
};
const listeners: Record<string, (() => void)[]> = {};
vi.stubGlobal('window', {
  burrowly: {
    sessions: api,
    shell: {
      onOutput: vi.fn(),
      onStatus: vi.fn(),
      onConfirmRequest: vi.fn(),
      historyList: vi.fn(() => Promise.resolve({ entries: [] })),
      open: vi.fn(() => Promise.resolve({ shellId: 'main-shell' })),
      close: vi.fn(() => Promise.resolve()),
    },
  },
  addEventListener: (type: string, listener: () => void) => {
    (listeners[type] ??= []).push(listener);
  },
});

const { collectionKey, useBrowseUi } = await import('../browse/store');
const { useConnectionsUi } = await import('../connections/store');
const { useShells } = await import('../shell/shell-store');
const state = await import('./session-state');
const { SAVE_DELAY_MS, SAVE_MAX_WAIT_MS, flushSave, openSession, resetAutosaveForTests } = state;

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const ID = '33333333-3333-4333-8333-333333333333';
const target = (collection: string) => ({
  connectionId: A,
  database: 'shop',
  collection,
  type: 'collection' as const,
});

const savedTabs = (): unknown[] =>
  api.save.mock.calls.map(
    ([request]) => (request as { snapshot: SessionSnapshot }).snapshot.tabs.length,
  );

beforeEach(() => {
  vi.useFakeTimers();
  resetAutosaveForTests();
  useBrowseUi.setState({ tabs: [], activeTabId: null });
  useShells.setState({ sessions: {} });
  for (const fn of Object.values(api)) fn.mockReset();
  api.create.mockResolvedValue({ id: ID, name: 'Unnamed-1' });
  api.save.mockResolvedValue({ updatedAt: '2026-11-11T00:00:00.000Z' });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('autosave', () => {
  state.startAutosave();

  it('saves once changes pause, and only what changed', async () => {
    await state.startNewSession();
    useBrowseUi.getState().openTab(target('orders'));
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 10);
    expect(api.save).not.toHaveBeenCalled();
    useBrowseUi.getState().openTab(target('items'));
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(savedTabs()).toEqual([2]);
    // Showing the same tab again changes nothing: nothing is written.
    useBrowseUi.getState().activateTab(collectionKey(A, 'shop', 'items'));
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(api.save).toHaveBeenCalledTimes(1);
  });

  it('saves at least every few seconds while the user keeps typing', async () => {
    await state.startNewSession();
    useBrowseUi.getState().openTab(target('orders'));
    const id = collectionKey(A, 'shop', 'orders');
    for (let typed = 0; typed < SAVE_MAX_WAIT_MS + SAVE_DELAY_MS; typed += 200) {
      useBrowseUi.getState().updateTab(id, (tab) => ({ script: `${tab.script}x` }));
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(api.save).toHaveBeenCalled();
    expect(api.save.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('saves at once when the window loses focus or closes', async () => {
    await state.startNewSession();
    useBrowseUi.getState().openTab(target('orders'));
    for (const listener of listeners['blur'] ?? []) listener();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.save).toHaveBeenCalledTimes(1);
    useBrowseUi.getState().openTab(target('items'));
    for (const listener of listeners['pagehide'] ?? []) listener();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.save).toHaveBeenCalledTimes(2);
  });

  it('saves nothing before a session is started', async () => {
    useBrowseUi.getState().openTab(target('orders'));
    await vi.advanceTimersByTimeAsync(SAVE_MAX_WAIT_MS * 2);
    await flushSave();
    expect(api.save).not.toHaveBeenCalled();
  });

  it('shows why a save failed, and saves the same tabs again on the next try', async () => {
    await state.startNewSession();
    api.save.mockRejectedValueOnce(new Error('This session is too large to keep.'));
    useBrowseUi.getState().openTab(target('orders'));
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(state.useSessionsUi.getState().saveError).toBe('This session is too large to keep.');
    await flushSave();
    expect(api.save).toHaveBeenCalledTimes(2);
    expect(state.useSessionsUi.getState().saveError).toBeNull();
  });
});

describe('opening a session', () => {
  const kept = (snapshot: SessionSnapshot): Session => ({
    version: 1,
    id: ID,
    name: 'Reports',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    openedAt: '2026-11-01T00:00:00.000Z',
    snapshot,
  });

  it('saves the session left first, then shows the kept tabs without saving them back', async () => {
    const OTHER = '44444444-4444-4444-8444-444444444444';
    api.create.mockResolvedValueOnce({ id: OTHER, name: 'Unnamed-2' });
    await state.startNewSession();
    useBrowseUi.getState().openTab(target('draft'));
    api.open.mockResolvedValue({
      session: kept({
        tabs: [
          { kind: 'shell', connectionId: B, database: 'test', draft: 'show dbs' },
          { kind: 'server', connectionId: A, section: 'status', database: null },
        ],
        activeTab: 1,
      }),
    });
    await openSession(ID);
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(api.save.mock.calls[0]?.[0]).toMatchObject({ id: OTHER });
    expect(state.useSessionsUi.getState().current).toEqual({ id: ID, name: 'Reports' });
    const { tabs, activeTabId } = useBrowseUi.getState();
    expect(tabs.map((tab) => tab.kind)).toEqual(['shell', 'server']);
    expect(activeTabId).toBe(tabs[1]?.id);
    await vi.advanceTimersByTimeAsync(SAVE_MAX_WAIT_MS * 2);
    expect(api.save).toHaveBeenCalledTimes(1);
  });

  it('keeps a shell waiting, its input as typed, until its connection is connected', async () => {
    api.open.mockResolvedValue({
      session: kept({
        tabs: [{ kind: 'shell', connectionId: B, database: 'test', draft: 'show dbs' }],
        activeTab: 0,
      }),
    });
    await openSession(ID);
    const tabId = useBrowseUi.getState().tabs[0]!.id;
    expect(useShells.getState().sessions[tabId]).toMatchObject({
      status: 'waiting',
      draft: 'show dbs',
    });
    expect(window.burrowly.shell.open).not.toHaveBeenCalled();
    useConnectionsUi.getState().applyState({ id: B, status: 'connected' } as never);
    await vi.advanceTimersByTimeAsync(0);
    expect(window.burrowly.shell.open).toHaveBeenCalledWith({ connectionId: B, database: 'test' });
    expect(useShells.getState().sessions[tabId]).toMatchObject({
      status: 'idle',
      draft: 'show dbs',
    });
  });

  it('starts a new session in place of the one deleted while open', async () => {
    await state.startNewSession();
    useBrowseUi.getState().openTab(target('orders'));
    api.create.mockResolvedValueOnce({ id: B, name: 'Unnamed-1' });
    await state.deleteSession(ID);
    expect(api.delete).toHaveBeenCalledWith({ id: ID });
    // Nothing was saved into the session being deleted.
    expect(api.save).not.toHaveBeenCalled();
    expect(state.useSessionsUi.getState().current).toEqual({ id: B, name: 'Unnamed-1' });
    expect(useBrowseUi.getState().tabs).toEqual([]);
  });
});
