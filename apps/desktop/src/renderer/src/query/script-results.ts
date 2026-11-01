// SPDX-License-Identifier: GPL-3.0-or-later

import { queryOptions, useQueries } from '@tanstack/react-query';
import { parseCanonical, type BsonValue } from '@burrowly/core';
import type { ScriptNoticeCode } from '@burrowly/shared';
import { cancellable, collectionQueryKey } from '../browse/document-queries';
import type { CollectionTab, ResultView } from '../browse/store';

/** A statement's result, parsed once for every view. */
export type ScriptResult =
  | { kind: 'value'; value: BsonValue; notices: ScriptNoticeCode[] }
  | { kind: 'document'; document: BsonValue | null; notices: ScriptNoticeCode[] }
  | { kind: 'documents'; documents: BsonValue[]; truncated: boolean; notices: ScriptNoticeCode[] }
  | { kind: 'values'; values: BsonValue[]; truncated: boolean; notices: ScriptNoticeCode[] };

/**
 * How one statement of a run is fetched. Its key sits under the tab's
 * page key, so Stop cancels it with the pages. Each run fetches once:
 * running again is a new run.
 */
function scriptResultOptions(tab: CollectionTab, view: ResultView, index: number) {
  const { connectionId, database, collection } = tab;
  return queryOptions({
    queryKey: [...collectionQueryKey(tab), 'page', 'script', tab.runId, index, view.text] as const,
    queryFn: ({ signal }) =>
      cancellable(signal, async (requestId): Promise<ScriptResult> => {
        const result = await window.burrowly.script.run({
          requestId,
          connectionId,
          database,
          collection,
          statement: view.text,
          recordHistory: true,
        });
        switch (result.kind) {
          case 'value':
            return { ...result, value: parseCanonical(result.value) };
          case 'document':
            return {
              ...result,
              document: result.document === null ? null : parseCanonical(result.document),
            };
          case 'documents':
            return { ...result, documents: result.documents.map(parseCanonical) };
          case 'values':
            return { ...result, values: result.values.map(parseCanonical) };
        }
      }),
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
  });
}

/**
 * The results of the run's statements that main runs once (every one of
 * them at once, so switching tabs shows each at once). Plain finds have
 * none here: they page through `useResultPages`.
 */
export function useScriptResults(tab: CollectionTab) {
  return useQueries({
    queries: tab.results.map((view, index) => ({
      ...scriptResultOptions(tab, view, index),
      enabled: view.run === 'script',
    })),
  });
}

/** How a result's tab sums it up: a count of what it holds. */
export function scriptResultSize(result: ScriptResult): { count: number; more: boolean } {
  switch (result.kind) {
    case 'value':
      return { count: 1, more: false };
    case 'document':
      return { count: result.document === null ? 0 : 1, more: false };
    case 'documents':
      return { count: result.documents.length, more: result.truncated };
    case 'values':
      return { count: result.values.length, more: result.truncated };
  }
}
