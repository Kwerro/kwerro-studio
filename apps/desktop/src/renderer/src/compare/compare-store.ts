// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';
import type { CompareSide, CompareStartRequest, CompareSummary } from '@burrowly/shared';
import { useBrowseUi } from '../browse/store';

/** What the renderer knows of a compare: how to name its sides, and its latest counts. */
export interface CompareMeta {
  compareId: string;
  jobId: string;
  left: string;
  right: string;
  leftSide: CompareSide;
}

export interface CompareEntryState {
  meta: CompareMeta;
  summary: CompareSummary | null;
}

/** A side chosen in the dialog, before it is a request. */
export interface SideChoice {
  connectionId: string;
  database: string;
  collection: string;
}

interface CompareUi {
  compares: Record<string, CompareEntryState>;
  /** The Compare dialog, with the left side filled in when it was opened from a collection. */
  setup: { left: SideChoice | null } | null;
  openSetup: (left?: SideChoice | null) => void;
  closeSetup: () => void;
}

export const useCompareUi = create<CompareUi>()((set) => ({
  compares: {},
  setup: null,
  openSetup: (left = null) => set({ setup: { left } }),
  closeSetup: () => set({ setup: null }),
}));

/**
 * The compares started in this window, kept across a reload (sessionStorage
 * lasts as long as the window): main keeps running them, and their tabs and
 * the sidebar find them again. Names and ids only, never results.
 */
const KEPT_KEY = 'burrowly.compares';

function readKept(): CompareMeta[] {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(KEPT_KEY) ?? '[]');
    return Array.isArray(kept) ? (kept as CompareMeta[]) : [];
  } catch {
    return [];
  }
}

function writeKept(): void {
  try {
    const metas = Object.values(useCompareUi.getState().compares).map(({ meta }) => meta);
    sessionStorage.setItem(KEPT_KEY, JSON.stringify(metas.slice(-10)));
  } catch {
    // Without storage, a reload forgets the compares; main still finishes them.
  }
}

function setSummary(summary: CompareSummary): void {
  useCompareUi.setState((ui) => {
    const known = ui.compares[summary.compareId];
    if (!known) return ui;
    // A late progress event never takes an ended compare back to running.
    if (known.summary && known.summary.state !== 'running' && summary.state === 'running')
      return ui;
    return { compares: { ...ui.compares, [summary.compareId]: { ...known, summary } } };
  });
}

let listening = false;

/** Follows compares' progress, and finds again those of this window after a reload. */
export function followCompares(): () => void {
  if (listening) return () => undefined;
  listening = true;
  const stop = window.burrowly.compare.onProgress(setSummary);
  for (const meta of readKept()) {
    useCompareUi.setState((ui) => ({
      compares: { ...ui.compares, [meta.compareId]: { meta, summary: null } },
    }));
    void window.burrowly.compare
      .result({ compareId: meta.compareId, offset: 0, limit: 1 })
      .then(({ summary }) => setSummary(summary))
      .catch(() => {
        // Main no longer keeps it: forget it here too.
        useCompareUi.setState((ui) => {
          const { [meta.compareId]: _gone, ...rest } = ui.compares;
          return { compares: rest };
        });
        writeKept();
      });
  }
  return () => {
    listening = false;
    stop();
  };
}

/** Names a side in tabs and lists: `db.collection`, with what selects its documents. */
export function sideLabel(side: CompareSide, sourceText: (kind: 'query' | 'pipeline') => string) {
  const name = `${side.database}.${side.collection}`;
  if (side.pipeline !== undefined) return `${name} (${sourceText('pipeline')})`;
  if (side.query) return `${name} (${sourceText('query')})`;
  return name;
}

/** Starts a compare in main and shows its tab. */
export async function startCompare(
  request: Omit<CompareStartRequest, 'compareId'>,
  labels: { left: string; right: string },
): Promise<void> {
  const compareId = crypto.randomUUID();
  const { jobId } = await window.burrowly.compare.start({ ...request, compareId });
  const meta: CompareMeta = { compareId, jobId, ...labels, leftSide: request.left };
  useCompareUi.setState((ui) => ({
    compares: {
      ...ui.compares,
      [compareId]: { meta, summary: ui.compares[compareId]?.summary ?? null },
    },
  }));
  writeKept();
  showCompare(meta);
  // Progress sent before the compare was known here (a small one may have ended already).
  void window.burrowly.compare
    .result({ compareId, offset: 0, limit: 1 })
    .then(({ summary }) => setSummary(summary))
    .catch(() => undefined);
}

/** Shows a compare's tab, opening it again if it was closed. */
export function showCompare(meta: CompareMeta): void {
  useBrowseUi.getState().openCompareTab({
    compareId: meta.compareId,
    connectionId: meta.leftSide.connectionId,
    database: meta.leftSide.database,
    left: meta.left,
    right: meta.right,
  });
}
