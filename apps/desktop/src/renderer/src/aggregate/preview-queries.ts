// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { parseCanonical, type BsonValue } from '@burrowly/core';
import { cancellable, collectionQueryKey } from '../browse/document-queries';
import type { CollectionTab } from '../browse/store';

/** How long typing must pause before previews run again. */
export const PREVIEW_DELAY_MS = 400;
/** Previews running at once; the others wait their turn. */
const MAX_RUNNING = 4;

export interface StagePreviewPage {
  documents: BsonValue[];
  hasMore: boolean;
  truncatedBySize: boolean;
}

/** A value that follows `value` once it has stayed the same for `delay` ms. */
export function useSettled<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

let running = 0;
const waiting: (() => void)[] = [];

/**
 * Runs `work` once fewer than MAX_RUNNING previews run. A preview that
 * ends hands its turn straight to the next waiting; one aborted while
 * waiting leaves the queue.
 */
async function inTurn<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  if (running < MAX_RUNNING) {
    running += 1;
  } else {
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        signal.removeEventListener('abort', abort);
        resolve();
      };
      const abort = () => {
        const at = waiting.indexOf(start);
        if (at !== -1) waiting.splice(at, 1);
        reject(new DOMException('The preview was cancelled.', 'AbortError'));
      };
      waiting.push(start);
      signal.addEventListener('abort', abort, { once: true });
    });
  }
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

/** The preview of each pipeline given; null skips one (its preview is closed, or cannot run). */
export function useStagePreviews(
  tab: CollectionTab,
  pipelines: (string | null)[],
  sampleInput: boolean,
) {
  const { connectionId, database, collection } = tab;
  return useQueries({
    queries: pipelines.map((pipeline) => ({
      queryKey: [...collectionQueryKey(tab), 'pipeline-preview', pipeline, sampleInput] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        inTurn(signal, () =>
          cancellable(signal, async (requestId): Promise<StagePreviewPage> => {
            const page = await window.burrowly.aggregate.preview({
              requestId,
              connectionId,
              database,
              collection,
              pipeline: pipeline ?? '[]',
              sampleInput,
            });
            return { ...page, documents: page.documents.map(parseCanonical) };
          }),
        ),
      enabled: pipeline !== null,
      staleTime: 30_000,
      gcTime: 15_000,
      // A refused stage stays refused until it changes.
      retry: false,
    })),
  });
}
