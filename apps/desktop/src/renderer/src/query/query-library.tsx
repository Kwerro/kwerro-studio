// SPDX-License-Identifier: GPL-3.0-or-later

import { queryScriptText } from '@burrowly/core';
import type { CollectionRef, QueryText } from '@burrowly/shared';
import { t } from '../i18n';
import { HistoryButton, Library, type LibraryKind } from '../library/library';

export interface QueryLibraryProps {
  /** The tab's collection: its history and saved queries are listed. */
  target: CollectionRef;
  /** What Save would keep now; null when there is nothing to save. */
  toSave: () => QueryText | null;
  /** Puts a query in the editor, without running it. */
  onOpen: (query: QueryText) => void;
  /** Shows why Save did nothing; null clears it. */
  onNotice: (notice: string | null) => void;
}

/** A query as one line of script, the way both editor modes can read it. */
function queryText(query: QueryText, collection: string): string {
  return query.mode === 'script' ? query.script : queryScriptText(query.query, collection);
}

function QueryLine({ text: query, collection }: { text: QueryText; collection: string }) {
  const text = queryText(query, collection);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="shrink-0 rounded border border-border px-1 text-[10px] text-muted uppercase">
        {t(`query.mode.${query.mode}`)}
      </span>
      <span className="truncate font-mono text-xs" title={text}>
        {text.replace(/\s+/g, ' ').trim()}
      </span>
    </span>
  );
}

const QUERIES: LibraryKind<QueryText> = {
  cacheKey: 'queries',
  historyList: async (ref) =>
    (await window.burrowly.query.historyList(ref)).entries.map(({ id, ranAt, query }) => ({
      id,
      ranAt,
      text: query,
    })),
  historyDelete: (request) => window.burrowly.query.historyDelete(request),
  savedList: async (ref) =>
    (await window.burrowly.query.savedList(ref)).queries.map(({ id, name, query }) => ({
      id,
      name,
      text: query,
    })),
  savedSave: (request, query) => window.burrowly.query.savedSave({ ...request, query }),
  savedDelete: (id) => window.burrowly.query.savedDelete({ id }),
  Line: QueryLine,
  fullText: queryText,
  strings: {
    historyOf: 'library.historyOf',
    historyEmpty: 'library.historyEmpty',
    savedFor: 'library.savedFor',
    savedEmpty: 'library.savedEmpty',
    deleteSaved: 'library.deleteSaved',
    saveTitle: 'library.saveTitle',
    replaces: 'library.replaces',
    nothingToSave: 'library.nothingToSave',
  },
};

/** History, Saved and Save for the query bar. */
export function QueryLibrary(props: QueryLibraryProps) {
  return <Library kind={QUERIES} {...props} />;
}

/** The clock beside the filter: the same history as the History button. */
export function QueryHistoryButton(props: Pick<QueryLibraryProps, 'target' | 'onOpen'>) {
  return <HistoryButton kind={QUERIES} {...props} />;
}
