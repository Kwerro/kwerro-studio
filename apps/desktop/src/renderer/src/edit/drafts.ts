// SPDX-License-Identifier: GPL-3.0-or-later

import { create } from 'zustand';
import { inlineLiteralText, sameValue, type BsonDocument, type BsonValue } from '@burrowly/core';

/** Why the last save of a draft did not go through. */
export type DraftProblem =
  { kind: 'conflict' } | { kind: 'gone' } | { kind: 'failed'; message: string };

/**
 * A document changed in place but not saved yet. `original` is the version
 * the user started from: saving compares against it, so changes others
 * made meanwhile are never overwritten.
 */
export interface DocumentDraft {
  key: string;
  collection: string;
  id: BsonValue;
  original: BsonDocument;
  edited: BsonDocument;
  problem?: DraftProblem;
}

/** Identifies a document across pages and refreshes: its collection and `_id`. */
export function draftKey(collection: string, id: BsonValue): string {
  return `${collection}\u0000${inlineLiteralText(id)}`;
}

/**
 * The drafts with this one put in: replacing the draft of the same
 * document, or dropping it once it matches the original again.
 */
export function withDraft(drafts: DocumentDraft[], draft: DocumentDraft): DocumentDraft[] {
  const others = drafts.filter((entry) => entry.key !== draft.key);
  return sameValue(draft.original, draft.edited) ? others : [...others, draft];
}

interface DraftsState {
  /** Drafts by tab id, in the order they were started. */
  byTab: Record<string, DocumentDraft[]>;
  put: (tabId: string, draft: DocumentDraft) => void;
  update: (tabId: string, key: string, change: Partial<DocumentDraft>) => void;
  remove: (tabId: string, keys: string[]) => void;
}

export const useDrafts = create<DraftsState>((set) => ({
  byTab: {},
  put: (tabId, draft) =>
    set(({ byTab }) => ({ byTab: { ...byTab, [tabId]: withDraft(byTab[tabId] ?? [], draft) } })),
  update: (tabId, key, change) =>
    set(({ byTab }) => ({
      byTab: {
        ...byTab,
        [tabId]: (byTab[tabId] ?? []).map((draft) =>
          draft.key === key ? { ...draft, ...change } : draft,
        ),
      },
    })),
  remove: (tabId, keys) =>
    set(({ byTab }) => ({
      byTab: {
        ...byTab,
        [tabId]: (byTab[tabId] ?? []).filter((draft) => !keys.includes(draft.key)),
      },
    })),
}));

const NO_DRAFTS: DocumentDraft[] = [];

/** The unsaved documents of a tab. */
export function useTabDrafts(tabId: string): DocumentDraft[] {
  return useDrafts((state) => state.byTab[tabId] ?? NO_DRAFTS);
}
