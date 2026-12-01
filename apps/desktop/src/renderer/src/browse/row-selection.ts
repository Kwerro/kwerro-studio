// SPDX-License-Identifier: GPL-3.0-or-later

import { useState } from 'react';
import { fieldOf, inlineLiteralText, type BsonValue } from '@kwerro/core';

/**
 * Documents of the shown page ticked by the user, by their position on the
 * page, so that several can be deleted at once. A new page (or a new result)
 * starts with nothing ticked.
 */
export interface RowSelection {
  isSelected: (index: number) => boolean;
  /** Ticks or unticks one document; with `range`, every document from the last one ticked. */
  toggle: (index: number, range: boolean) => void;
  /** Whether none, some or all of the page's documents are ticked. */
  state: 'none' | 'some' | 'all';
  /** Ticks every document, or none when all are ticked. */
  toggleAll: () => void;
}

export interface Selected {
  indexes: ReadonlySet<number>;
  /** The document last ticked or unticked; a range starts there. */
  anchor: number | null;
}

export const nothingSelected: Selected = { indexes: new Set(), anchor: null };

/** The selection after a click on a document's box. */
export function toggled(selected: Selected, index: number, range: boolean): Selected {
  const indexes = new Set(selected.indexes);
  if (range && selected.anchor !== null) {
    // A range takes the state of the box the range started from.
    const on = selected.indexes.has(selected.anchor);
    const [from, to] = [Math.min(selected.anchor, index), Math.max(selected.anchor, index)];
    for (let at = from; at <= to; at += 1) {
      if (on) indexes.add(at);
      else indexes.delete(at);
    }
  } else if (indexes.has(index)) {
    indexes.delete(index);
  } else {
    indexes.add(index);
  }
  return { indexes, anchor: index };
}

/** Each ticked document's `_id`, in page order; documents without one are left out. */
export function selectedIds(documents: readonly BsonValue[], selected: Selected): BsonValue[] {
  return [...selected.indexes]
    .sort((a, b) => a - b)
    .map((index) => documents[index])
    .map((document) => (document === undefined ? undefined : fieldOf(document, '_id')))
    .filter((id): id is BsonValue => id !== undefined);
}

/** A filter matching exactly these `_id`s, as the query bar would have it typed. */
export function idFilter(ids: readonly BsonValue[]): string {
  return `{ _id: { $in: [${ids.map((id) => inlineLiteralText(id)).join(', ')}] } }`;
}

/** The ticked documents of a page; `page` is the fetched page, so a new one clears them. */
export function useRowSelection(
  page: object | undefined,
  count: number,
): { selection: RowSelection; selected: Selected; clear: () => void } {
  const [state, setState] = useState<{ page: object | undefined; selected: Selected }>({
    page,
    selected: nothingSelected,
  });
  // Another page or result: nothing is ticked any more (set while rendering, as React advises).
  const current = state.page === page ? state : { page, selected: nothingSelected };
  if (current !== state) setState(current);
  const { selected } = current;
  const ticked = [...selected.indexes].filter((index) => index < count).length;
  const set = (next: Selected) => setState({ page, selected: next });
  return {
    selected,
    clear: () => set(nothingSelected),
    selection: {
      isSelected: (index) => selected.indexes.has(index),
      toggle: (index, range) => set(toggled(selected, index, range)),
      state: ticked === 0 ? 'none' : ticked === count ? 'all' : 'some',
      toggleAll: () =>
        set(
          ticked === count
            ? nothingSelected
            : { indexes: new Set(Array.from({ length: count }, (_, at) => at)), anchor: null },
        ),
    },
  };
}
