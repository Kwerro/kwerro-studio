// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';
import {
  SHELL_HISTORY_PER_DATABASE,
  type ShellConfirmRequest,
  type ShellOutput,
  type ShellRef,
  type ShellStatus,
  type ShellStatusEvent,
} from '@burrowly/shared';
import { useBrowseUi, type OpenTab } from '../browse/store';
import { useConnectionsUi } from '../connections/store';
import { errorMessage } from '../error-message';
import { freshWalk, remember, type HistoryWalk } from './history-walk';
import { appendLines, trimEntries, type InputEntry, type ShellEntry } from './output';

/*
 * The shells of the shell tabs, one per tab. Main runs each in its own
 * process; this keeps what the tab shows: the output, the input being typed,
 * and the history Up and Down walk. A shell whose tab closes (by its ×,
 * with its connection, or any other way) is closed in main too.
 */

export interface ShellSession {
  ref: ShellRef;
  /** Main's id; null until the shell has started, or when it could not. */
  shellId: string | null;
  /**
   * `waiting` for its connection (a shell of a session opened again),
   * `starting` until main answers, `failed` when it could not start.
   */
  status: 'waiting' | 'starting' | 'failed' | ShellStatus;
  /** Why it could not start. */
  startError?: string;
  entries: ShellEntry[];
  /** Entries dropped from the top to stay within the limits. */
  removed: number;
  /** The input as typed. */
  draft: string;
  /** Inputs, newest first: those kept by main, and those run here. */
  history: string[];
  walk: HistoryWalk;
  /** A destructive write waiting for the user. */
  confirm?: Pick<ShellConfirmRequest, 'confirmId' | 'evaluationId' | 'write'>;
}

interface ShellsState {
  sessions: Record<string, ShellSession>;
}

export const useShells = create<ShellsState>()(() => ({ sessions: {} }));

function update(tabId: string, change: (session: ShellSession) => Partial<ShellSession>): void {
  useShells.setState((state) => {
    const session = state.sessions[tabId];
    return session
      ? { sessions: { ...state.sessions, [tabId]: { ...session, ...change(session) } } }
      : state;
  });
}

function updateEntry(
  tabId: string,
  entryId: string,
  change: (entry: InputEntry) => Partial<InputEntry>,
): void {
  update(tabId, (session) => ({
    entries: session.entries.map((entry) =>
      entry.kind === 'input' && entry.id === entryId ? { ...entry, ...change(entry) } : entry,
    ),
  }));
}

function addEntry(tabId: string, entry: ShellEntry): void {
  update(tabId, (session) => {
    const { entries, removed } = trimEntries([...session.entries, entry]);
    return { entries, removed: session.removed + removed };
  });
}

const tabOfShell = (shellId: string): string | undefined =>
  Object.entries(useShells.getState().sessions).find(
    ([, session]) => session.shellId === shellId,
  )?.[0];

function receiveOutput({ shellId, evaluationId, lines, dropped }: ShellOutput): void {
  const tabId = tabOfShell(shellId);
  if (tabId) updateEntry(tabId, evaluationId, (entry) => appendLines(entry, lines, dropped));
}

function receiveConfirm({ shellId, confirmId, evaluationId, write }: ShellConfirmRequest): void {
  const tabId = tabOfShell(shellId);
  if (tabId) update(tabId, () => ({ confirm: { confirmId, evaluationId, write } }));
}

/** Runs the waiting write, or cancels it: the input then stops, and its entry says why. */
export function answerConfirm(tabId: string, confirmed: boolean, confirmation?: string): void {
  const session = useShells.getState().sessions[tabId];
  const waiting = session?.confirm;
  if (!session?.shellId || !waiting) return;
  update(tabId, () => ({ confirm: undefined }));
  if (!confirmed) updateEntry(tabId, waiting.evaluationId, () => ({ cancelled: true }));
  void window.burrowly.shell
    .confirm({
      shellId: session.shellId,
      confirmId: waiting.confirmId,
      confirmed,
      ...(confirmation !== undefined && { confirmation }),
    })
    .catch(() => undefined);
}

function receiveStatus({ shellId, status, database }: ShellStatusEvent): void {
  const tabId = tabOfShell(shellId);
  if (!tabId) return;
  // `use` changed the database: the tab's title and its history follow.
  update(tabId, (session) => ({
    status,
    ...(session.ref.database !== database && { ref: { ...session.ref, database } }),
  }));
  useBrowseUi.getState().setShellDatabase(tabId, database);
}

/** Closes in main the shells whose tabs are gone. */
function sync(tabs: OpenTab[]): void {
  const open = new Set(tabs.map((tab) => tab.id));
  const { sessions } = useShells.getState();
  const gone = Object.keys(sessions).filter((tabId) => !open.has(tabId));
  if (gone.length === 0) return;
  const next = { ...sessions };
  for (const tabId of gone) {
    const shellId = next[tabId]?.shellId;
    if (shellId) void window.burrowly.shell.close({ shellId }).catch(() => undefined);
    delete next[tabId];
  }
  useShells.setState({ sessions: next });
}

let started = false;

function start(): void {
  if (started) return;
  started = true;
  window.burrowly.shell.onOutput(receiveOutput);
  window.burrowly.shell.onStatus(receiveStatus);
  window.burrowly.shell.onConfirmRequest(receiveConfirm);
  useBrowseUi.subscribe((ui, previous) => {
    if (ui.tabs !== previous.tabs) sync(ui.tabs);
  });
  useConnectionsUi.subscribe((ui, previous) => {
    if (ui.states !== previous.states) startWaiting();
  });
}

const isConnected = (connectionId: string): boolean => {
  const status = useConnectionsUi.getState().states[connectionId]?.status;
  return status === 'connected' || status === 'reconnecting';
};

/** Starts the shells that wait for a connection now connected. */
function startWaiting(): void {
  for (const [tabId, session] of Object.entries(useShells.getState().sessions)) {
    if (session.status !== 'waiting' || !isConnected(session.ref.connectionId)) continue;
    update(tabId, () => ({ status: 'starting' }));
    void startShell(tabId);
  }
}

/**
 * The shells of a session opened again, with their inputs as typed. Each
 * starts once its connection is connected; nothing typed is run.
 */
export function restoreShells(
  shells: readonly { tabId: string; connectionId: string; database: string; draft: string }[],
): void {
  start();
  useShells.setState((state) => {
    const sessions = { ...state.sessions };
    for (const { tabId, connectionId, database, draft } of shells) {
      sessions[tabId] = {
        ref: { connectionId, database },
        shellId: null,
        status: 'waiting',
        entries: [],
        removed: 0,
        draft,
        history: [],
        walk: freshWalk,
      };
    }
    return { sessions };
  });
  for (const { tabId } of shells) void loadHistory(tabId);
  startWaiting();
}

async function startShell(tabId: string): Promise<void> {
  const session = useShells.getState().sessions[tabId];
  if (!session) return;
  try {
    const { shellId } = await window.burrowly.shell.open(session.ref);
    // The tab closed while the shell started.
    if (!useShells.getState().sessions[tabId]) {
      void window.burrowly.shell.close({ shellId }).catch(() => undefined);
      return;
    }
    update(tabId, () => ({ shellId, status: 'idle' }));
  } catch (error: unknown) {
    update(tabId, () => ({ status: 'failed', startError: errorMessage(error) }));
  }
}

async function loadHistory(tabId: string): Promise<void> {
  const session = useShells.getState().sessions[tabId];
  if (!session) return;
  try {
    const { entries } = await window.burrowly.shell.historyList(session.ref);
    update(tabId, (current) => ({
      // Inputs run while the list loaded stay newest.
      history: current.history.reduceRight(
        (history, code) => remember(history, code, SHELL_HISTORY_PER_DATABASE),
        entries.map((entry) => entry.code),
      ),
    }));
  } catch {
    // Without its history the shell still works; Up just finds less.
  }
}

/** Opens a shell on a connection and database in a new tab, and shows it. */
/** The database a shell opens on when nothing names one, as mongosh does. */
export const DEFAULT_SHELL_DATABASE = 'test';

export function openShell(ref: ShellRef): string {
  start();
  const tabId = useBrowseUi.getState().openShellTab(ref);
  useShells.setState((state) => ({
    sessions: {
      ...state.sessions,
      [tabId]: {
        ref,
        shellId: null,
        status: 'starting',
        entries: [],
        removed: 0,
        draft: '',
        history: [],
        walk: freshWalk,
      },
    },
  }));
  void startShell(tabId);
  void loadHistory(tabId);
  return tabId;
}

/** `cls` (as in mongosh) clears the output instead of running. */
const isClear = (code: string): boolean => /^cls\s*;?$/.test(code.trim());

/** Runs an input; its entry fills in as output arrives and when it ends. */
export async function runInput(tabId: string, code: string): Promise<void> {
  const session = useShells.getState().sessions[tabId];
  if (!session || code.trim() === '') return;
  if (session.status !== 'idle' || !session.shellId) return;
  const { shellId } = session;
  update(tabId, (current) => ({
    draft: '',
    walk: freshWalk,
    history: remember(current.history, code.trim(), SHELL_HISTORY_PER_DATABASE),
  }));
  if (isClear(code)) {
    clearOutput(tabId);
    return;
  }
  const evaluationId = crypto.randomUUID();
  addEntry(tabId, { kind: 'input', id: evaluationId, code, lines: [], bytes: 0, dropped: 0 });
  update(tabId, () => ({ status: 'running' }));
  try {
    const response = await window.burrowly.shell.evaluate({ shellId, evaluationId, code });
    updateEntry(tabId, evaluationId, () => ({ result: { kind: 'response', response } }));
    // A write still waiting when its input ended no longer waits.
    update(tabId, (current) =>
      current.confirm?.evaluationId === evaluationId ? { confirm: undefined } : {},
    );
    const { outcome } = response;
    update(tabId, (current) => ({
      status:
        outcome.kind === 'hostEnded'
          ? outcome.reason === 'closed'
            ? current.status
            : 'crashed'
          : current.status === 'running'
            ? 'idle'
            : current.status,
    }));
  } catch (error: unknown) {
    updateEntry(tabId, evaluationId, () => ({
      result: { kind: 'failed', message: errorMessage(error) },
    }));
    update(tabId, (current) =>
      current.confirm?.evaluationId === evaluationId ? { confirm: undefined } : {},
    );
    update(tabId, (current) => ({
      status: current.status === 'running' ? 'idle' : current.status,
    }));
  }
}

export function stopInput(tabId: string): void {
  const shellId = useShells.getState().sessions[tabId]?.shellId;
  if (shellId) void window.burrowly.shell.stop({ shellId }).catch(() => undefined);
}

/** Starts the shell again, in a new process: its variables are lost, its output kept. */
export async function restartShell(tabId: string): Promise<void> {
  const session = useShells.getState().sessions[tabId];
  if (!session || session.status === 'starting') return;
  const { shellId } = session;
  if (!shellId && !isConnected(session.ref.connectionId)) {
    update(tabId, () => ({ status: 'waiting' }));
    return;
  }
  update(tabId, () => ({ status: 'starting' }));
  if (!shellId) {
    await startShell(tabId);
    return;
  }
  try {
    await window.burrowly.shell.restart({ shellId });
    addEntry(tabId, { kind: 'restarted', id: crypto.randomUUID() });
    update(tabId, () => ({ status: 'idle' }));
  } catch (error: unknown) {
    update(tabId, () => ({ status: 'failed', startError: errorMessage(error) }));
  }
}

export function clearOutput(tabId: string): void {
  update(tabId, (session) => ({
    // A running input keeps its entry, so its output still has somewhere to go.
    entries: session.entries.filter((entry) => entry.kind === 'input' && !entry.result),
    removed: 0,
  }));
}

export function setDraft(tabId: string, draft: string, walk?: HistoryWalk): void {
  update(tabId, () => (walk ? { draft, walk } : { draft }));
}

/** Forgets inputs deleted from the stored history: one, or all of them. */
export function forgetHistory(tabId: string, code?: string): void {
  update(tabId, (session) => ({
    history: code === undefined ? [] : session.history.filter((other) => other !== code),
    walk: freshWalk,
  }));
}
