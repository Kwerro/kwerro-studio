// SPDX-License-Identifier: GPL-3.0-or-later

import { keepPreviousData, queryOptions, useQueries, useQuery } from '@tanstack/react-query';
import { parseCanonical, type BsonValue } from '@burrowly/core';
import type { ExplainVerbosity, ScriptNoticeCode } from '@burrowly/shared';
import { cancellable, collectionQueryKey, type DocumentPage } from '../browse/document-queries';
import type { CollectionTab, ResultView } from '../browse/store';

/** A statement's result, parsed once for every view. */
export type ScriptResult =
  | { kind: 'value'; value: BsonValue; notices: ScriptNoticeCode[] }
  | { kind: 'document'; document: BsonValue | null; notices: ScriptNoticeCode[] }
  | { kind: 'documents'; documents: BsonValue[]; truncated: boolean; notices: ScriptNoticeCode[] }
  | { kind: 'values'; values: BsonValue[]; truncated: boolean; notices: ScriptNoticeCode[] }
  | {
      kind: 'explain';
      plan: BsonValue;
      verbosity: ExplainVerbosity;
      notices: ScriptNoticeCode[];
    };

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
          case 'explain':
            return { ...result, plan: parseCanonical(result.plan) };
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
    case 'explain':
      return { count: 1, more: false };
    case 'document':
      return { count: result.document === null ? 0 : 1, more: false };
    case 'documents':
      return { count: result.documents.length, more: result.truncated };
    case 'values':
      return { count: result.values.length, more: result.truncated };
  }
}

/**
 * One page of an aggregate statement's output, as Milestone 6's runs read
 * it: the pipeline again with `$skip` and `$limit`. The first page keeps
 * the statement in history.
 */
function aggregatePageOptions(tab: CollectionTab, view: ResultView, index: number, skip: number) {
  const { connectionId, database, pageSize } = tab;
  return queryOptions({
    queryKey: [
      ...collectionQueryKey(tab),
      'page',
      'aggregate',
      tab.runId,
      index,
      view.text,
      skip,
      pageSize,
    ] as const,
    queryFn: ({ signal }) =>
      cancellable(signal, async (requestId): Promise<DocumentPage> => {
        const page = await window.burrowly.aggregate.run({
          requestId,
          connectionId,
          database,
          collection: view.collection,
          // Main reads the pipeline from the statement.
          pipeline: '[]',
          script: view.text,
          skip,
          limit: pageSize,
          ...(skip === 0 && { recordHistory: view.text }),
        });
        return { ...page, documents: page.documents.map(parseCanonical) };
      }),
    staleTime: Infinity,
    gcTime: 15_000,
    retry: false,
  });
}

/**
 * The first page of every aggregate of a run, so each tab shows its size
 * at once; the one on screen is the page it is on.
 */
export function useAggregatePages(tab: CollectionTab) {
  return useQueries({
    queries: tab.results.map((view, index) => ({
      ...aggregatePageOptions(tab, view, index, index === tab.activeResult ? tab.skip : 0),
      enabled: view.run === 'aggregate',
    })),
  });
}

/** The page of the aggregate on show; the previous page stays while the next loads. */
export function useAggregatePage(tab: CollectionTab, enabled: boolean) {
  const view = tab.results[tab.activeResult];
  return useQuery({
    ...aggregatePageOptions(tab, view ?? emptyView, tab.activeResult, tab.skip),
    enabled: enabled && view?.run === 'aggregate',
    placeholderData: keepPreviousData,
  });
}

/** How many documents the aggregate on show outputs; null once counting takes too long. */
export function useAggregateCount(tab: CollectionTab, enabled: boolean) {
  const view = tab.results[tab.activeResult];
  const { connectionId, database } = tab;
  return useQuery({
    queryKey: [
      ...collectionQueryKey(tab),
      'count',
      'aggregate',
      tab.runId,
      tab.activeResult,
      view?.text ?? '',
    ] as const,
    queryFn: ({ signal }) =>
      cancellable(signal, (requestId) =>
        window.burrowly.aggregate.count({
          requestId,
          connectionId,
          database,
          collection: view?.collection ?? tab.collection,
          pipeline: '[]',
          script: view?.text ?? '',
        }),
      ),
    enabled: enabled && view?.run === 'aggregate',
    staleTime: 60_000,
    retry: false,
  });
}

const emptyView: ResultView = {
  collection: '',
  type: 'collection',
  label: '',
  text: '',
  run: 'aggregate',
  applied: { filter: '', projection: '', skip: 0, limit: 0 },
  sort: [],
  skip: 0,
  previousSkips: [],
  record: { mode: 'script', script: '' },
};
